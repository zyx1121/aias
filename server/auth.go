package main

import (
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const sessionCookie = "aias_session"

var slugPattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$`)

type Auth struct {
	sessionSecret string
	account       account
	Inference     string
	Domain        string
	mu            sync.Mutex
	attempts      map[string][]time.Time
}

type account struct {
	Username string `json:"username"`
	Salt     string `json:"salt"`
	Hash     string `json:"hash"`
}

func passwordHash(password, salt string) string {
	hash, err := pbkdf2.Key(sha256.New, password, []byte(salt), 600000, 32)
	if err != nil {
		panic(err)
	}
	return hex.EncodeToString(hash)
}

func loadAccount(dir string) (account, error) {
	p := filepath.Join(dir, "account.json")
	data, err := os.ReadFile(p)
	if os.IsNotExist(err) {
		value := account{Username: env("AIAS_ADMIN_USERNAME", "user"), Salt: randomToken()}
		value.Hash = passwordHash(env("AIAS_ADMIN_PASSWORD", "user"), value.Salt)
		data, err = json.Marshal(value)
		if err != nil {
			return account{}, err
		}
		f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return account{}, err
		}
		_, err = f.Write(data)
		closeErr := f.Close()
		if err != nil {
			return account{}, err
		}
		return value, closeErr
	}
	if err != nil {
		return account{}, err
	}
	var value account
	if json.Unmarshal(data, &value) != nil || value.Username == "" || len(value.Salt) < 32 || len(value.Hash) != 64 {
		return account{}, fmt.Errorf("invalid account file")
	}
	return value, nil
}

func randomToken() string {
	b := make([]byte, 36)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func loadKey(dir, role string) (string, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	p := filepath.Join(dir, role+"-key")
	data, err := os.ReadFile(p)
	if os.IsNotExist(err) {
		key := randomToken()
		f, e := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return "", e
		}
		_, e = f.WriteString(key)
		f.Close()
		return key, e
	}
	if err != nil {
		return "", err
	}
	key := strings.TrimSpace(string(data))
	if len(key) < 32 {
		return "", fmt.Errorf("invalid %s key file", role)
	}
	return key, nil
}

func NewAuth(dir, domain string) (*Auth, error) {
	secret, err := loadKey(dir, "session")
	if err != nil {
		return nil, err
	}
	inference, err := loadKey(dir, "inference")
	if err != nil {
		return nil, err
	}
	account, err := loadAccount(dir)
	if err != nil {
		return nil, err
	}
	// A separate private secret prevents retired management keys from signing sessions.
	return &Auth{sessionSecret: secret, account: account, Inference: inference, Domain: strings.ToLower(domain), attempts: map[string][]time.Time{}}, nil
}

func hostname(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		return strings.ToLower(h)
	}
	return strings.ToLower(host)
}

func (a *Auth) AllowedHost(r *http.Request) bool {
	h := hostname(r.Host)
	if h == "localhost" || h == "127.0.0.1" || h == "::1" {
		return true
	}
	if a.Domain == "" {
		return false
	}
	return h == a.Domain || (strings.HasSuffix(h, "."+a.Domain) && slugPattern.MatchString(strings.TrimSuffix(h, "."+a.Domain)))
}

func sameOrigin(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true
	}
	u, err := url.Parse(o)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http") && strings.EqualFold(u.Host, r.Host)
}

func equal(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

func (a *Auth) signature(payload string) string {
	h := hmac.New(sha256.New, []byte(a.sessionSecret))
	h.Write([]byte(payload))
	return hex.EncodeToString(h.Sum(nil))
}

func (a *Auth) Session() string {
	p := strconv.FormatInt(time.Now().Add(12*time.Hour).Unix(), 10) + "." + randomToken()
	return p + "." + a.signature(p)
}

func (a *Auth) Role(r *http.Request) string {
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
		if equal(auth[7:], a.Inference) {
			return "inference"
		}
	}
	if c, err := r.Cookie(sessionCookie); err == nil {
		parts := strings.Split(c.Value, ".")
		if len(parts) == 3 {
			expires, err := strconv.ParseInt(parts[0], 10, 64)
			if err == nil && expires > time.Now().Unix() && equal(a.signature(parts[0]+"."+parts[1]), parts[2]) {
				return "admin"
			}
		}
	}
	return ""
}

func (a *Auth) Login(r *http.Request, username, password string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	ip := hostname(r.RemoteAddr)
	now := time.Now()
	for addr, attempts := range a.attempts {
		fresh := attempts[:0]
		for _, t := range attempts {
			if now.Sub(t) < time.Minute {
				fresh = append(fresh, t)
			}
		}
		if len(fresh) == 0 {
			delete(a.attempts, addr)
		} else {
			a.attempts[addr] = fresh
		}
	}
	if len(a.attempts[ip]) >= 10 {
		return false
	}
	a.attempts[ip] = append(a.attempts[ip], now)
	if len(username) > 128 || len(password) > 1024 {
		return false
	}
	hash := passwordHash(password, a.account.Salt)
	if equal(username, a.account.Username) && equal(hash, a.account.Hash) {
		delete(a.attempts, ip)
		return true
	}
	return false
}
