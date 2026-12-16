# Node networking

AIAS accepts `localhost`, loopback IPs, its configured `AIAS_PUBLIC_DOMAIN`, and one model label under that domain. Inference uses Bearer keys. Browser administration uses a host-only session on the node root. Never rewrite a public request's Host to localhost; localhost MCP intentionally supports existing local clients.

The NVIDIA development node (furnace) uses this path since 2026-12-16:

```text
nvidia.aias.zyx.tw and *.nvidia.aias.zyx.tw
  -> DNS-only A record, 140.113.194.229
  -> Caddy in gateway CT 200
  -> Tailscale, 100.100.1.100:11401 on furnace (tailscale serve)
  -> application gateway, 127.0.0.1:11402 on Windows
  -> Go control plane, 127.0.0.1:11400 in the dedicated aias WSL distro
  -> private model containers
```

The DNS records, the tailnet grant and the Caddy site live in `zyx-tw/network`. Change them there. The Caddy site blocks public MCP and forwards streaming responses immediately. It does not expose Ollama or individual model container ports.

Tailscale itself listens on port 11401. There is no portproxy and no Windows firewall rule on furnace. The setting is stored by the Tailscale service, so it returns after a reboot:

```sh
tailscale serve --bg --tcp 11401 tcp://127.0.0.1:11402
tailscale serve status --json
tailscale serve --tcp=11401 off   # undo
```

A narrow SNAT rule on the PVE host translates gateway CT 200 traffic to the host's Tailscale address for the return route. The tailnet policy permits only that address to reach port 11401:

```sh
iptables -t nat -A POSTROUTING -s 10.10.10.200/32 -d 100.100.1.100/32 \
  -o tailscale0 -p tcp --dport 11401 -j SNAT --to-source 100.100.1.2
```

Persist this one manual rule without copying dynamic PVE firewall or Tailscale chains into the boot-time rules file.

Caddy renews the certificate of the node root by itself. The wildcard certificate is a stored file that expires on 2026-12-31. Its renewal needs a Cloudflare token that can edit DNS records of `zyx.tw`; the previous token expired on 2026-11-21.

Set `AIAS_PUBLIC_DOMAIN=nvidia.aias.zyx.tw` in `/opt/aias/.env` and recreate only the AIAS service when no jobs or requests are running. Certificates must cover both the node root and `*.nvidia.aias.zyx.tw`; a certificate for `*.aias.zyx.tw` does not cover model aliases.

The Intel node is offline: its laptop is no longer in the tailnet, and its public records are removed. It used `intel.aias.zyx.tw` and `*.intel.aias.zyx.tw`, with the same DNS-only gateway address. Its upstream is laptop at `100.100.1.101:11401`, forwarded to the native Go service at `127.0.0.1:11400`. Use `deploy/intel.Caddyfile`, an independent TLS certificate, and the same narrow SNAT rule with destination `100.100.1.101/32`. Intel configuration lives in `C:\ProgramData\aias\node.json`; each node owns separate account, session, and inference credentials.

On laptop, Ethernet has IPv4/IPv6 metric 10 and Wi-Fi has metric 300. The validated wired address is `192.168.1.49`; routing uses the stable Tailscale address. The USB Ethernet adapter negotiates 100 Mbps. Interface indices can change after reboot; use `Find-NetRoute -RemoteIPAddress 1.1.1.1` to verify the active wired route.

### Intel portproxy recovery after reboot

On 2026-10-03, Windows restarted and recovered the native service and its three models, but IP Helper did not create the configured Tailscale listener. The public gateway returned 502 while local `/health` remained healthy. Replacing only the existing `100.100.1.101:11401 -> 127.0.0.1:11400` rule restored the listener and public inference. `netsh ... set` alone did not repair it. Do not restart IP Helper indiscriminately: Tailscale depends on it.

The Intel host now has an administrator-owned `aias-gateway-repair` scheduled task. It runs as SYSTEM at startup and once per minute, using only Windows `cmd`, `netsh`, `netstat`, and `findstr`. Its action checks that the existing rule is present, leaves a healthy listener unchanged, and re-adds that exact rule only when its listener is missing:

```bat
netsh interface portproxy show v4tov4 | findstr /C:"100.100.1.101" >nul && (netstat -ano -p tcp | findstr /C:"100.100.1.101:11401 " | findstr /C:"LISTENING" >nul || (netsh interface portproxy delete v4tov4 listenaddress=100.100.1.101 listenport=11401 & netsh interface portproxy add v4tov4 listenaddress=100.100.1.101 listenport=11401 connectaddress=127.0.0.1 connectport=11400))
```

The task has a 30-second execution limit and ignores overlapping starts. It does not change the firewall, public access scope, model processes, or Windows protection settings. The full cleanup script removes this task; to retire only this gateway rule, remove the rule and unregister `aias-gateway-repair`.

## Verification

```sh
curl https://nvidia.aias.zyx.tw/health
# 401 without an authenticated browser session:
curl -o /dev/null -w '%{http_code}' https://nvidia.aias.zyx.tw/api/v1/status
# 404 at the public gateway:
curl -o /dev/null -w '%{http_code}' https://nvidia.aias.zyx.tw/mcp
```

Use the inference key with `/v1/models` and an actual chat/generation request on a model hostname. Check streaming, certificate validation, the preserved Host header, and a mismatched model rejection. A DNS record or successful git update alone does not prove deployment.


## Application gateway (0.4)

On nodes that use a portproxy, update the existing public rule from `127.0.0.1:11400` to `127.0.0.1:11402`. furnace already sends port 11401 to the application gateway through `tailscale serve`. The Node.js gateway forwards model traffic to Go on 11400 with the original Host header. Public DNS, TLS wildcard certificates, firewall source restrictions, and gateway upstream port 11401 stay the same. Update any gateway-repair task to restore port 11402, so a later reboot cannot silently bypass application routing.

Applications use the reserved `app-` hostname prefix, for example `app-magicprompt.intel.aias.zyx.tw`. The existing wildcard certificate covers these names. Worker ports bind only to loopback; no firewall rule should expose the worker directly. Anonymous app access returns 401. The store issues a short-lived launch ticket and the application gateway replaces it with a host-only app cookie before redirecting to `/`. Generated assets, upload routes, and SSE stay on that application host. Only HTTP and SSE are supported in the initial packages.

The service config is `C:\ProgramData\aias\applications.json`. It selects a loopback listen port, the existing Go port, a node domain, the owned WSL Docker distro, and an immutable application image. Put the same public node domain in `C:\ProgramData\aias\node.json` before provisioning the gateway. Keep the configuration and state under the existing administrator-owned directory. Local access starts at port 11402 and opens an isolated loopback application port.
