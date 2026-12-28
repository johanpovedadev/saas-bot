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
| Puertos | ninguno hacia internet. Por dentro, uno al azar en `127.0.0.1` que el sistema elige en cada arranque (el 28 dic 2026 fue el 38497). No va en `config/ports.json` porque no es fijo, y no choca con los registrados: Linux elige estos entre 32768 y 60999, y todos los de `ports.json` están por debajo de 10000 |
| Sesión de Claude | cuenta de Johan (`claude auth login`); vence: ver `claude auth status --text`, línea `Sign-in ends` |

## Revisar

```bash
systemctl is-active claude-rc
journalctl -u claude-rc -n 30 --no-pager
systemctl status claude-rc --no-pager   # la línea Memory: dice cuánto gasta
sudo ss -tlnp | grep -i claude | fold -w 60   # debe salir solo una línea con 127.0.0.1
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

## Por confirmar

- Cómo se instaló `/usr/bin/claude` (no fue con el instalador nativo, que lo pone en `~/.local/bin`). Si fue con npm
  o apt, no se actualiza solo. Comprobar: `claude doctor`.

## Si se cae

- `Workspace not trusted`: correr una vez a mano `cd ~/lion-stack && claude remote-control --name "Servidor Oracle"`,
  contestar `y`, salir con Ctrl+C y `sudo systemctl restart claude-rc`.
- `You must be logged in`: renovar la sesión (arriba).
- Quedó en `failed` tras 5 caídas en 10 min: revisar `journalctl`, arreglar y `sudo systemctl restart claude-rc`.
