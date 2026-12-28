# Claude en el servidor de Oracle (Remote Control)

**En fácil:** es como tener AnyDesk en el servidor, pero para Claude. El servidor sale a buscar la conexión, así que
no hay que abrir puertos hacia internet. Desde la app de Claude se ve como el computador `lion-servidor`, con la carpeta `lion-stack`.

**Técnico:** Claude Code 2.1.357 (`/usr/bin/claude`) corriendo `claude remote-control` en modo servidor como servicio
de systemd (`claude-rc`). Conexiones de salida por HTTPS a Anthropic; ningún puerto abierto hacia internet.

Truco para recordarlo: "systemd = Servicios de Windows, `claude-rc` = el AnyDesk de Claude".

Instalado por Johan el 28 dic 2026, por SSH desde PowerShell del PC.

## Cómo quedó

| Qué | Valor |
|---|---|
| Servicio | `/etc/systemd/system/claude-rc.service` (copia en `deploy/oracle/claude-rc.service`) |
| Carpeta de trabajo | `/home/ubuntu/lion-stack` (desde ahí Claude también lee `~/saas-bot`, `~/agentvents`, etc. con comandos) |
| Conversaciones a la vez | 2 (`--capacity 2`), porque el servidor tiene 5,8 GB de RAM |
| Techo de memoria | 1,5 GB (`MemoryMax=1500M`) |
| Puertos | ninguno, comprobado con `ss -tlnp` el 28 dic 2026. Un `127.0.0.1:38497` que apareció era de un `claude` viejo abierto a mano el 23 dic (ver "Qué procesos son normales") |
| Sesión de Claude | cuenta de Johan (`claude auth login`); vence: ver `claude auth status --text`, línea `Sign-in ends` |

## Revisar

```bash
systemctl is-active claude-rc
journalctl -u claude-rc -n 30 --no-pager
systemctl status claude-rc --no-pager   # la línea Memory: dice cuánto gasta
sudo ss -tlnp | grep -i claude   # no debe salir nada
```

## Renovar la sesión (antes de la fecha de `Sign-in ends`; la primera vence entre el 21 y el 24 ene 2027)

```bash
claude auth login
sudo systemctl restart claude-rc
```

No sirve `claude setup-token` ni una variable `ANTHROPIC_API_KEY` o `CLAUDE_CODE_OAUTH_TOKEN`: Remote Control pide
la sesión normal de claude.ai.

## Actualizar el servicio desde este repo

```bash
sudo cp ~/saas-bot/deploy/oracle/claude-rc.service /etc/systemd/system/claude-rc.service
sudo systemctl daemon-reload
sudo systemctl restart claude-rc
```

## Actualizar Claude Code

Está instalado con npm de forma global (`/usr/lib/node_modules/@anthropic-ai/claude-code`, visto con `pgrep -a claude`
el 28 dic 2026), así que **no se actualiza solo**. Para actualizarlo:

```bash
sudo npm install -g @anthropic-ai/claude-code@latest
claude --version
sudo systemctl restart claude-rc
```

## Qué procesos son normales

`pgrep -a claude` debe mostrar el servicio (`claude remote-control --name Servidor Oracle ...`) y un proceso hijo
`claude.exe --print --sdk-url ...` por cada conversación abierta (máximo 2). Un `claude` suelto sin más palabras es
una sesión vieja abierta a mano: se cierra con `kill <número>`.

## Si se cae

- `Workspace not trusted`: correr una vez a mano `cd ~/lion-stack && claude remote-control --name "Servidor Oracle"`,
  contestar `y`, salir con Ctrl+C y `sudo systemctl restart claude-rc`.
- `You must be logged in`: renovar la sesión (arriba).
- Quedó en `failed` tras 5 caídas en 10 min: revisar `journalctl`, arreglar y `sudo systemctl restart claude-rc`.
