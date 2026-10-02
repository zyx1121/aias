package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

var decoders = make(chan struct{}, 2)

type boundedWriter struct {
	dst       io.Writer
	remaining int64
}

func (w *boundedWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > w.remaining {
		return 0, errors.New("decoded audio exceeds two hours")
	}
	n, err := w.dst.Write(p)
	w.remaining -= int64(n)
	return n, err
}

func decodeWAV(ctx context.Context, compose, dir string) (string, float64, error) {
	select {
	case decoders <- struct{}{}:
		defer func() { <-decoders }()
	case <-ctx.Done():
		return "", 0, ctx.Err()
	}
	name := "aias-decode-" + randomID()[:12]
	path := filepath.Join(dir, "audio.wav")
	out, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", 0, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "docker", "compose", "-f", compose, "--progress", "quiet", "run", "--rm", "--no-deps", "-T", "--name", name, "decoder", filepath.Join(dir, "input"), "7200", "235000000", "2147483648")
	var stderr bytes.Buffer
	cmd.Stdout = &boundedWriter{dst: out, remaining: 240000000}
	cmd.Stderr = &lineWriter{tail: &stderr}
	err = cmd.Run()
	out.Close()
	cleanup, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	exec.CommandContext(cleanup, "docker", "rm", "-f", name).Run()
	if err != nil {
		return "", 0, fmt.Errorf("audio decoding failed: %s", stderr.String())
	}
	duration, err := fixWAV(path)
	return path, duration, err
}

func fixWAV(path string) (float64, error) {
	f, err := os.OpenFile(path, os.O_RDWR, 0600)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return 0, err
	}
	header := make([]byte, 4096)
	n, err := f.Read(header)
	if err != nil && err != io.EOF {
		return 0, err
	}
	header = header[:n]
	if n < 44 || string(header[:4]) != "RIFF" || string(header[8:12]) != "WAVE" {
		return 0, errors.New("decoder did not produce a WAV file")
	}
	for p := 12; p+8 <= len(header); {
		size := int64(binary.LittleEndian.Uint32(header[p+4 : p+8]))
		if string(header[p:p+4]) == "data" {
			length := info.Size() - int64(p) - 8
			duration := float64(length) / 32000
			if duration <= 0 || duration > 7200 {
				return 0, errors.New("audio must be between zero and two hours")
			}
			b := make([]byte, 4)
			binary.LittleEndian.PutUint32(b, uint32(info.Size()-8))
			if _, err = f.WriteAt(b, 4); err != nil {
				return 0, err
			}
			binary.LittleEndian.PutUint32(b, uint32(length))
			_, err = f.WriteAt(b, int64(p+4))
			return duration, err
		}
		if size > 4096 {
			return 0, errors.New("invalid WAV header")
		}
		p += 8 + int(size) + (int(size) & 1)
	}
	return 0, errors.New("WAV data chunk is missing")
}

func (a *App) transcribe(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 65<<20)
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		apiError(w, 400, errors.New("upload an audio file up to 64 MB"))
		return
	}
	defer r.MultipartForm.RemoveAll()
	alias, err := a.alias(r, r.FormValue("model"))
	if err != nil {
		apiError(w, 400, err)
		return
	}
	capability := "transcription"
	if r.FormValue("operation") == "diarization" {
		capability = "diarization"
	}
	d, recipe, release, err := a.manager.Lease(alias, capability)
	if err != nil {
		apiError(w, 409, err)
		return
	}
	input, _, err := r.FormFile("file")
	if err != nil {
		release()
		apiError(w, 400, errors.New("an audio file is required"))
		return
	}
	defer input.Close()
	work := env("AIAS_AUDIO_WORK", "/work")
	if err = os.MkdirAll(work, 0711); err != nil {
		release()
		apiError(w, 500, err)
		return
	}
	dir, err := os.MkdirTemp(work, "aias-upload-")
	if err != nil {
		release()
		apiError(w, 500, err)
		return
	}
	os.Chmod(dir, 0711)
	out, err := os.OpenFile(filepath.Join(dir, "input"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		os.RemoveAll(dir)
		release()
		apiError(w, 500, err)
		return
	}
	n, err := io.Copy(out, io.LimitReader(input, (64<<20)+1))
	out.Close()
	if err != nil || n > 64<<20 || n == 0 {
		os.RemoveAll(dir)
		release()
		apiError(w, 400, errors.New("audio file is empty or exceeds 64 MB"))
		return
	}
	language := r.FormValue("language")
	if language == "" {
		language = "zh"
	}
	if strings.Contains(language, "-") {
		language = strings.Split(language, "-")[0]
	}
	if len(language) > 8 {
		os.RemoveAll(dir)
		release()
		apiError(w, 400, errors.New("invalid language"))
		return
	}
	traditional := r.FormValue("traditional") != "false"
	a.manager.mu.Lock()
	job := a.manager.jobLocked(capability, alias, func(ctx context.Context, j *Job) error {
		defer release()
		defer os.RemoveAll(dir)
		a.manager.progress(j)("Decoding audio")
		wav, duration, err := decodeWAV(ctx, env("AIAS_COMPOSE", "/opt/aias/compose.yaml"), dir)
		if err != nil {
			return err
		}
		var result map[string]any
		if capability == "diarization" {
			a.manager.Refresh(ctx)
			burstRelease, err := a.manager.reserveBurst(alias, int(duration/60*40)+128)
			if err != nil {
				return err
			}
			defer burstRelease()
			file, err := os.Open(wav)
			if err != nil {
				return err
			}
			defer file.Close()
			req, _ := http.NewRequest("POST", d.Runtime.URL+"/diarize?mode=offline", file)
			req.Header.Set("Content-Type", "audio/wav")
			resp, err := (&http.Client{Timeout: 30 * time.Minute}).Do(req)
			if err != nil {
				a.manager.recoverRuntime(alias)
				return err
			}
			defer resp.Body.Close()
			if resp.StatusCode != 200 {
				return responseError(resp)
			}
			if err = json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&result); err != nil {
				a.manager.recoverRuntime(alias)
				return err
			}
		} else {
			a.manager.progress(j)("Transcribing audio")
			result, err = whisperRequest(d.Runtime.URL, recipe.Model, wav, language)
			if err != nil {
				a.manager.recoverRuntime(alias)
				return err
			}
			if traditional && language == "zh" {
				convertTraditional(result)
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		result["audio_s"] = duration
		result["model"] = recipe.Model
		a.manager.mu.Lock()
		j.Result = result
		a.manager.mu.Unlock()
		return nil
	})
	a.manager.mu.Unlock()
	if strings.HasPrefix(r.URL.Path, "/v1/") {
		completed, err := a.waitJob(r.Context(), job.ID)
		if err != nil {
			apiError(w, 502, err)
			return
		}
		jsonReply(w, 200, completed.Result)
		return
	}
	jsonReply(w, 202, job)
}

func whisperRequest(base, model, wav, language string) (map[string]any, error) {
	reader, writer := io.Pipe()
	form := multipart.NewWriter(writer)
	go func() {
		var err error
		defer func() {
			if err != nil {
				writer.CloseWithError(err)
			} else {
				form.Close()
				writer.Close()
			}
		}()
		for key, value := range map[string]string{"model": model, "language": language, "response_format": "verbose_json"} {
			if err = form.WriteField(key, value); err != nil {
				return
			}
		}
		var part io.Writer
		part, err = form.CreateFormFile("file", "audio.wav")
		if err != nil {
			return
		}
		var f *os.File
		f, err = os.Open(wav)
		if err != nil {
			return
		}
		defer f.Close()
		_, err = io.Copy(part, f)
	}()
	req, _ := http.NewRequest("POST", base+"/v1/audio/transcriptions", reader)
	req.Header.Set("Content-Type", form.FormDataContentType())
	resp, err := (&http.Client{Timeout: 30 * time.Minute}).Do(req)
	if err != nil {
		reader.CloseWithError(err)
		return nil, err
	}
	defer resp.Body.Close()
	defer reader.Close()
	if resp.StatusCode != 200 {
		return nil, responseError(resp)
	}
	var result map[string]any
	err = json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&result)
	return result, err
}

func convertTraditional(result map[string]any) {
	convert := func(s string) string {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "opencc", "-c", "s2tw")
		cmd.Stdin = strings.NewReader(s)
		out, err := cmd.Output()
		if err != nil {
			return s
		}
		return string(out)
	}
	if text, ok := result["text"].(string); ok {
		result["text"] = convert(text)
	}
	if segments, ok := result["segments"].([]any); ok {
		for _, value := range segments {
			if segment, ok := value.(map[string]any); ok {
				if text, ok := segment["text"].(string); ok {
					segment["text"] = convert(text)
				}
			}
		}
	}
}
