# Node networking

AIAS accepts `localhost`, loopback IPs, its configured `AIAS_PUBLIC_DOMAIN`, and one model label under that domain. Inference uses Bearer keys. Browser administration uses a host-only session on the node root. Never rewrite a public request's Host to localhost; localhost MCP intentionally supports existing local clients.

The NVIDIA development node uses this path:

```text
nvidia.aias.zyx.tw and *.nvidia.aias.zyx.tw
  -> DNS-only A record, 140.113.194.229
  -> Caddy in gateway CT 200, TLS via Cloudflare DNS-01
  -> Tailscale, 100.100.1.100:11401 on king
  -> Windows portproxy, 127.0.0.1:11400
  -> Go control plane in the dedicated aias WSL distro
  -> private model containers
```

`deploy/nvidia.Caddyfile` is the node-specific gateway configuration. It blocks public MCP and forwards streaming responses immediately. It does not expose Ollama or individual model container ports. Caddy loads the Cloudflare credential from its existing protected environment file; no credential belongs in this repository or the Windows installer.

Windows portproxy listens only on king's Tailscale address. The `aias-gateway` firewall rule permits TCP 11401 from the PVE gateway path, not from the LAN or Internet. A narrow PVE SNAT rule translates gateway CT 200 traffic to PVE's Tailscale address for the return route:

```sh
iptables -t nat -A POSTROUTING -s 10.10.10.200/32 -d 100.100.1.100/32 \
  -o tailscale0 -p tcp --dport 11401 -j SNAT --to-source 100.100.1.2
```

Persist this one manual rule without copying dynamic PVE firewall or Tailscale chains into the boot-time rules file. Caddy uses a 30-second DNS propagation delay because this gateway cannot reach authoritative name servers over TCP 53; the certificate authority still validates the DNS-01 proof.

Set `AIAS_PUBLIC_DOMAIN=nvidia.aias.zyx.tw` in `/opt/aias/.env` and recreate only the AIAS service when no jobs or requests are running. Certificates must cover both the node root and `*.nvidia.aias.zyx.tw`; a certificate for `*.aias.zyx.tw` does not cover model aliases.

The Intel node uses `intel.aias.zyx.tw` and `*.intel.aias.zyx.tw`, with the same DNS-only gateway address. Its upstream is laptop at `100.100.1.101:11401`, forwarded to the native Go service at `127.0.0.1:11400`. Use `deploy/intel.Caddyfile`, an independent TLS certificate, and the same narrow SNAT rule with destination `100.100.1.101/32`. Intel configuration lives in `C:\ProgramData\aias\node.json`; each node owns separate account, session, and inference credentials.

On laptop, Ethernet interface 34 has IPv4/IPv6 metric 10 and Wi-Fi interface 7 has metric 300. The validated wired address is `192.168.1.49`; routing uses the stable Tailscale address. The USB Ethernet adapter negotiates 100 Mbps. Do not reuse these interface indices on another PC.

## Verification

```sh
curl https://nvidia.aias.zyx.tw/health
# 401 without an authenticated browser session:
curl -o /dev/null -w '%{http_code}' https://nvidia.aias.zyx.tw/api/v1/status
# 404 at the public gateway:
curl -o /dev/null -w '%{http_code}' https://nvidia.aias.zyx.tw/mcp
```

Use the inference key with `/v1/models` and an actual chat/generation request on a model hostname. Check streaming, certificate validation, the preserved Host header, and a mismatched model rejection. A DNS record or successful git update alone does not prove deployment.
