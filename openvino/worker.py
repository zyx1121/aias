"""Pinned OpenVINO inference worker. Management and scheduling belong to Go."""
import argparse
import json
import os
import hmac
import queue
import re
import threading
import time
import uuid


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['probe', 'download', 'serve'])
    parser.add_argument('--repo')
    parser.add_argument('--revision')
    parser.add_argument('--cache')
    parser.add_argument('--device', default='GPU', choices=['GPU'])
    parser.add_argument('--port', type=int)
    parser.add_argument('--context', type=int, default=2048)
    parser.add_argument('--output')
    args = parser.parse_args()
    if args.command == 'probe':
        import openvino as ov
        core = ov.Core()
        devices = {d: core.get_property(d, 'FULL_DEVICE_NAME') for d in core.available_devices}
        if 'GPU' not in devices:
            raise RuntimeError('OpenVINO cannot access the Intel GPU. Update the Windows Intel graphics driver.')
        result = {'device': 'GPU', 'name': devices['GPU'], 'devices': devices}
        with open(args.output, 'w', encoding='utf-8') as target:
            json.dump(result, target)
        print(json.dumps(result), flush=True)
        return
    if not args.repo or not re.fullmatch(r'OpenVINO/[A-Za-z0-9][A-Za-z0-9._-]{0,95}', args.repo):
        raise ValueError('Only reviewed OpenVINO publisher models are supported')
    if not args.revision or not re.fullmatch(r'[a-f0-9]{40}', args.revision):
        raise ValueError('An immutable model revision is required')
    from huggingface_hub import snapshot_download
    print('Preparing ' + args.repo, flush=True)
    path = snapshot_download(args.repo, revision=args.revision, cache_dir=args.cache,
                             allow_patterns=['*.xml', '*.bin', '*.json', '*.txt'],
                             local_files_only=args.command == 'serve')
    if args.command == 'download':
        print('Model files ready', flush=True)
        return
    import openvino_genai as genai
    from fastapi import FastAPI, HTTPException
    from fastapi.responses import StreamingResponse, JSONResponse
    import uvicorn

    pipe = genai.LLMPipeline(path, args.device)
    tokenizer = pipe.get_tokenizer()
    gate = threading.Lock()
    app = FastAPI(docs_url=None, redoc_url=None)

    token = os.environ.get('AIAS_WORKER_TOKEN', '')
    if len(token) < 32:
        raise RuntimeError('The private worker token is missing')

    @app.middleware('http')
    async def authenticate(request, call_next):
        if not hmac.compare_digest(request.headers.get('authorization', ''), 'Bearer ' + token):
            return JSONResponse({'error': 'Unauthorized'}, status_code=401)
        return await call_next(request)

    @app.get('/health')
    def health():
        return {'ok': True, 'device': args.device, 'model': args.repo, 'revision': args.revision}

    @app.post('/v1/chat/completions')
    def chat(body: dict):
        if body.get('model') != args.repo:
            raise HTTPException(400, 'Model does not match this worker')
        if not gate.acquire(blocking=False):
            raise HTTPException(409, 'Model is busy')
        try:
            messages = body.get('messages', [])
            if not messages or len(messages) > 100:
                raise ValueError('Invalid message count')
            for message in messages:
                if message.get('role') not in ('system', 'user', 'assistant') or not isinstance(message.get('content'), str):
                    raise ValueError('This recipe supports text messages only')
            prompt = tokenizer.apply_chat_template(messages, True, extra_context={'enable_thinking': body.get('reasoning_effort', 'none') != 'none'})
            input_tokens = tokenizer.encode(prompt).input_ids.shape[1]
            max_tokens = min(int(body.get('max_tokens', 512)), args.context // 2)
            if max_tokens < 1 or input_tokens + max_tokens > args.context:
                raise ValueError('Messages and output exceed the model context. Start a new chat or reduce max_tokens.')
            options = {'max_new_tokens': max_tokens, 'apply_chat_template': False}
            temperature = float(body.get('temperature', 0))
            options['do_sample'] = temperature > 0
            if temperature > 0:
                options.update(temperature=temperature, top_p=float(body.get('top_p', 1)))
            if 'seed' in body:
                options['rng_seed'] = int(body['seed'])
            if 'stop' in body:
                stop = body['stop']
                if isinstance(stop, str):
                    stop = [stop]
                if not isinstance(stop, list) or len(stop) > 8 or any(not isinstance(s, str) or len(s) > 200 for s in stop):
                    raise ValueError('Invalid stop strings')
                options['stop_strings'] = set(stop)
        except Exception as error:
            gate.release()
            raise HTTPException(400, str(error)) from error
        identifier = 'chatcmpl-' + uuid.uuid4().hex
        base = {'id': identifier, 'created': int(time.time()), 'model': args.repo}
        if not body.get('stream', False):
            try:
                result = str(pipe.generate(prompt, **options))
                return {**base, 'object': 'chat.completion', 'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': result}, 'finish_reason': 'stop'}]}
            finally:
                gate.release()
        events = queue.Queue()
        disconnected = threading.Event()

        def generate():
            def stream(text):
                if disconnected.is_set():
                    return genai.StreamingStatus.STOP
                events.put(text)
                return genai.StreamingStatus.RUNNING
            try:
                pipe.generate(prompt, streamer=stream, **options)
            except Exception as error:
                events.put({'error': {'message': str(error)}})
            finally:
                gate.release()
                events.put(None)

        def response():
            try:
                while True:
                    item = events.get()
                    if item is None:
                        chunk = {**base, 'object': 'chat.completion.chunk', 'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}
                        yield 'data: ' + json.dumps(chunk) + '\n\n'
                        yield 'data: [DONE]\n\n'
                        break
                    if isinstance(item, dict):
                        yield 'data: ' + json.dumps(item) + '\n\n'
                        break
                    chunk = {**base, 'object': 'chat.completion.chunk', 'choices': [{'index': 0, 'delta': {'content': item}, 'finish_reason': None}]}
                    yield 'data: ' + json.dumps(chunk) + '\n\n'
            finally:
                disconnected.set()

        threading.Thread(target=generate, daemon=True).start()
        return StreamingResponse(response(), media_type='text/event-stream')

    uvicorn.run(app, host='127.0.0.1', port=args.port, log_level='warning', access_log=False)


if __name__ == '__main__':
    main()
