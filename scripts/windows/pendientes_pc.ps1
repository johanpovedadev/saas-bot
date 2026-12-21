<#
=====================================================================================================================
 Todo lo que falta hacer desde el PC, en un solo script (Johan, 21 dic 2026: "Todas las que falta por mi equipo
 agruparlas en un solo script por favor"). Se abre con doble clic en pendientes_pc.bat (esta misma carpeta).

 EN FÁCIL: es una lista de chequeo que se hace sola. Va paso a paso, dice en pantalla qué hizo y si salió bien, y
 si un paso falla se detiene y dice qué hacer. Lo que solo tú puedes hacer (crear una llave en Google, aceptar un
 permiso, iniciar sesión en TikTok) no lo hace: te explica, te abre la página y espera. Se puede volver a correr las
 veces que sea: lo que ya quedó bien y no cambió, lo salta.

   1. Revisa carpetas, programas y la conexión con el servidor de Oracle (no cambia nada).
   2. Trae develop en saas-bot, AGentVents, lion-platform-api, lion-platform-web y Jarvis.
   3. Revisa el .env de AGentVents: quita SOCIAL_TENANT_ID=1 y avisa qué llaves faltan (nunca las muestra).
   4. Permiso de Google para el blog (si falta).
   5. Conecta TikTok para subir borradores (si falta y TikTok ya te aprobó video.upload).
   6. Sube AGentVents a Oracle (mudar_agentvents_oracle.bat): oficina de las 9, referentes, analista, blog y ventas.
   7. Revisa si las llaves de Instagram, YouTube y Meta sirven (revisar-llaves, sin publicar nada).
   8. Sube Lion Platform a Oracle (desplegar_oracle.bat): Centro de mando, Oficina de agentes y portada del negocio.
   9. Le da a Leo Financiero la llave de la Oficina de agentes (deploy/oracle/llave_oficina_leo.sh).
  10. Pasa o actualiza Jarvis en Oracle (instalar_jarvis_oracle.bat) y lo quita del PC.

 TÉRMINOS: orquestador (un script que llama a los otros en orden), idempotente (correrlo dos veces da lo mismo que
 una), "fallar rápido" (parar en el primer error en vez de seguir con algo roto). Truco para recordarlo: "un
 director de orquesta no toca los instrumentos: les dice cuándo entrar y para la música si uno desafina".

 Ensayo sin tocar nada (no baja, no sube, no cambia archivos):  pendientes_pc.bat ensayo
 Reglas: REGLAS_ECOSISTEMA.md (gitflow, nada de llaves en el código) y docs/DONDE_CORRE_CADA_COSA.md (regla 21).
 No abre puertos ni arranca servicios en el PC. Prueba: bot-wasap/test_pendientes_pc.js.
 Escrito para Windows PowerShell 5.1 (el que trae Windows): nada de funciones exclusivas de PowerShell 7.
=====================================================================================================================
#>
param(
  [switch]$Ensayo,
  [string]$Docs = $env:PENDIENTES_DOCS
)

$ErrorActionPreference = 'Continue'   # los programas (git, ssh) escriben avisos en stderr: se revisa el código de salida
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
if ($env:PENDIENTES_ENSAYO -eq '1') { $Ensayo = $true }

# ---------------------------------------------------------------------------------------------------------------------
# Dónde está cada cosa en el PC (todas las carpetas de proyectos viven juntas, en Documentos)
# ---------------------------------------------------------------------------------------------------------------------
# Sirve desde scripts\windows de saas-bot (carpeta empanadas) o suelto, por ejemplo en Descargas.
$Saas = $null
$candidatos = @((Join-Path $PSScriptRoot '..\..'))
if ($Docs) { $candidatos += (Join-Path $Docs 'empanadas'); $candidatos += (Join-Path $Docs 'saas-bot') }
if ($env:USERPROFILE) { $candidatos += (Join-Path $env:USERPROFILE 'Documents\empanadas'); $candidatos += (Join-Path $env:USERPROFILE 'Documents\saas-bot') }
foreach ($c in $candidatos) {
  if ((Test-Path (Join-Path $c '.git')) -and ("$(& git -C $c config --get remote.origin.url 2>$null)" -match 'saas-bot')) { $Saas = (Resolve-Path $c).Path; break }
}
if (-not $Saas) { Write-Host '  [X]  No encuentro la carpeta de saas-bot (empanadas) en Documentos.' -ForegroundColor Red; exit 1 }
if (-not $Docs) { $Docs = Split-Path $Saas -Parent }
$CarpetaEstado = $env:PENDIENTES_ESTADO
if (-not $CarpetaEstado) {
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = [System.IO.Path]::GetTempPath() }
  $CarpetaEstado = Join-Path $base 'LionPendientes'
}
$ArchivoEstado = Join-Path $CarpetaEstado 'estado.txt'
$LogFile = Join-Path $PSScriptRoot 'pendientes_pc.log'
$script:Resumen = New-Object System.Collections.ArrayList
$script:OracleIp = $null
$script:LlavePc = $null

$Repos = @(
  @{ Id = 'saas';  Nombre = 'saas-bot';               Carpetas = @($Saas);                                Remoto = 'saas-bot' },
  @{ Id = 'av';    Nombre = 'AGentVents';             Carpetas = @('AGentVents');                         Remoto = 'agentvents' },
  @{ Id = 'api';   Nombre = 'lion-platform-api';      Carpetas = @('lion-platform-api');                  Remoto = 'lion-platform-api' },
  @{ Id = 'web';   Nombre = 'lion-platform-web';      Carpetas = @('lion-platform-web');                  Remoto = 'lion-platform-web' },
  @{ Id = 'jarvis';Nombre = 'Jarvis (hermes-telegram-bot)'; Carpetas = @('LionTelegram', 'hermes-telegram-bot'); Remoto = 'hermes-telegram-bot' }
)

# Llaves del .env de AGentVents que se revisan (solo si están, nunca su valor) y cómo se consiguen.
$LlavesAv = @(
  @{ Clave = 'YOUTUBE_API_KEY'; Para = 'leer YouTube: referentes, virales y revisar llaves';
     Como = 'Google Cloud > APIs y servicios > Credenciales > Crear credenciales > Clave de API. Antes habilita "YouTube Data API v3" en la Biblioteca.';
     Pagina = 'https://console.cloud.google.com/apis/credentials' },
  @{ Clave = 'META_APP_ID'; Para = 'ver qué permisos tiene tu token de Instagram y cuándo vence';
     Como = 'developers.facebook.com > Mis apps > tu app: el "Identificador de la app" (va junto a META_APP_SECRET).';
     Pagina = 'https://developers.facebook.com/apps/' },
  @{ Clave = 'GOOGLE_TTS_API_KEY'; Para = 'la voz de Lion en el video del día';
     Como = 'la misma página de Credenciales de Google Cloud, con "Cloud Text-to-Speech API" habilitada.';
     Pagina = 'https://console.cloud.google.com/apis/credentials' }
)

# ---------------------------------------------------------------------------------------------------------------------
# Pantalla y registro
# ---------------------------------------------------------------------------------------------------------------------
function Anotar([string]$Texto) {
  try { Add-Content -Path $LogFile -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Texto) -Encoding UTF8 } catch { }
}
function Decir([string]$Texto, [string]$Color = 'Gray') { Write-Host $Texto -ForegroundColor $Color; Anotar $Texto }
function Titulo([string]$Texto) { Write-Host ''; Decir ('=' * 78) 'Cyan'; Decir "  $Texto" 'Cyan'; Decir ('=' * 78) 'Cyan' }
function Bien([string]$Texto) { Decir "  [OK] $Texto" 'Green' }
function Ojo([string]$Texto) { Decir "  [!!] $Texto" 'Yellow' }
function Mal([string]$Texto) { Decir "  [X]  $Texto" 'Red' }
function Info([string]$Texto) { Decir "       $Texto" 'Gray' }
function Agregar-Resumen([string]$Paso, [string]$Estado, [string]$Detalle) {
  [void]$script:Resumen.Add([pscustomobject]@{ Paso = $Paso; Estado = $Estado; Detalle = $Detalle })
}

# Pregunta de sí o no. En el ensayo contesta sola con la opción por defecto.
function Preguntar([string]$Texto, [bool]$PorDefecto = $false) {
  $opciones = if ($PorDefecto) { '(S/n)' } else { '(s/N)' }
  if ($Ensayo) { Info "$Texto $opciones -> (ensayo) contesto $(if ($PorDefecto) { 'sí' } else { 'no' })"; return $PorDefecto }
  $r = Read-Host "  $Texto $opciones"
  Anotar "Pregunta: $Texto -> '$r'"
  if ([string]::IsNullOrWhiteSpace($r)) { return $PorDefecto }
  return ($r.Trim().ToLower().StartsWith('s'))
}
function Esperar-Enter([string]$Texto) {
  if ($Ensayo) { Info "$Texto (ensayo: no espero)"; return }
  [void](Read-Host "  $Texto (Enter para seguir)")
}

# Para todo en el primer error, dice qué pasó y cómo seguir. Lo que ya quedó bien queda anotado.
function Parar([string]$Que, [string]$ComoSeguir) {
  Write-Host ''
  Mal $Que
  if ($ComoSeguir) { Info $ComoSeguir }
  Info 'Lo que ya salió bien quedó hecho. Cuando lo arregles, vuelve a dar doble clic: retoma sin repetir lo hecho.'
  Info "Registro completo: $LogFile"
  Mostrar-Resumen
  exit 1
}

# ---------------------------------------------------------------------------------------------------------------------
# Programas y archivos
# ---------------------------------------------------------------------------------------------------------------------
function Tiene-Programa([string]$Nombre) { return [bool](Get-Command $Nombre -ErrorAction SilentlyContinue) }

# Corre un programa, muestra lo que dice (con sangría) y devuelve su código de salida. En el ensayo solo lo dice.
function Correr([string]$Exe, [string[]]$Argumentos, [string]$Carpeta, [switch]$SiempreCorrer, [switch]$Callado) {
  $linea = "$Exe $($Argumentos -join ' ')"
  if ($Ensayo -and -not $SiempreCorrer) { Info "(ensayo) haría: $linea"; $script:UltimaSalida = @(); return 0 }
  Anotar "Corro: $linea (en $Carpeta)"
  $antes = Get-Location
  if ($Carpeta) { Set-Location $Carpeta }
  try {
    $salida = & $Exe @Argumentos 2>&1 | ForEach-Object { "$_" }
    $codigo = $LASTEXITCODE
  } finally { Set-Location $antes }
  $script:UltimaSalida = @($salida)
  foreach ($l in $script:UltimaSalida) { Anotar "   $l"; if (-not $Callado) { Write-Host "       $l" -ForegroundColor DarkGray } }
  if ($null -eq $codigo) { $codigo = 0 }
  return $codigo
}

# Corre un instalador .bat de otro repo (los que ya existían), sin que su "pause" lo detenga, y lee su registro.
function Correr-Bat([string]$Bat, [string]$Log, [string]$Marca) {
  if ($Ensayo) { Info "(ensayo) haría doble clic en $Bat y buscaría '$Marca' en su registro"; return $true }
  if (-not (Test-Path $Bat)) { Mal "No encuentro $Bat"; return $false }
  Anotar "Corro el instalador $Bat"
  $p = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/d', '/c', "`"$Bat`" < nul") -Wait -NoNewWindow -PassThru
  if (-not (Test-Path $Log)) { Mal "El instalador no dejó registro ($Log)"; return $false }
  $texto = [System.IO.File]::ReadAllText($Log)
  Anotar "Registro de $(Split-Path $Bat -Leaf):"; Anotar $texto
  Write-Host '       --- lo que dijo el instalador (últimas líneas) ---' -ForegroundColor DarkGray
  $texto -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 25 | ForEach-Object { Write-Host "       $_" -ForegroundColor DarkGray }
  return ($texto -match $Marca)
}

# --- .env: se mira qué claves tienen valor, nunca se muestra ni se guarda un valor --------------------------------
function Claves-ConValor([string]$Archivo) {
  $conValor = @{}
  if (-not (Test-Path $Archivo)) { return $conValor }
  foreach ($l in [System.IO.File]::ReadAllLines($Archivo)) {
    if ($l -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
      $v = $Matches[2].Trim().Trim('"').Trim("'")
      if ($v -and -not $v.StartsWith('#')) { $conValor[$Matches[1]] = $true }
    }
  }
  return $conValor
}

function Escribir-Texto([string]$Archivo, [string]$Texto) {
  [System.IO.File]::WriteAllText($Archivo, $Texto, (New-Object System.Text.UTF8Encoding $false))   # sin BOM: dotenv no lo entiende
}

# Quita las líneas que cumplen el patrón. Devuelve cuántas quitó. Respeta los saltos de línea que ya tenía el archivo.
function Quitar-Lineas([string]$Archivo, [string]$Patron) {
  $texto = [System.IO.File]::ReadAllText($Archivo)
  $salto = if ($texto -match "`r`n") { "`r`n" } else { "`n" }
  $lineas = $texto -split "`r?`n"
  $quedan = @($lineas | Where-Object { $_ -notmatch $Patron })
  $quitadas = $lineas.Count - $quedan.Count
  if ($quitadas -gt 0) { Escribir-Texto $Archivo ($quedan -join $salto) }
  return $quitadas
}

# Pone CLAVE=valor (reemplaza la línea si ya estaba). El valor no se muestra.
function Poner-Clave([string]$Archivo, [string]$Clave, [string]$Valor) {
  $texto = if (Test-Path $Archivo) { [System.IO.File]::ReadAllText($Archivo) } else { '' }
  $salto = if ($texto -match "`r`n") { "`r`n" } else { "`n" }
  $lineas = @($texto -split "`r?`n" | Where-Object { $_ -notmatch "^\s*$([regex]::Escape($Clave))\s*=" })
  while ($lineas.Count -gt 0 -and $lineas[-1] -eq '') { $lineas = @($lineas | Select-Object -First ($lineas.Count - 1)) }
  $lineas += "$Clave=$Valor"
  Escribir-Texto $Archivo (($lineas -join $salto) + $salto)
}

function Respaldar([string]$Archivo, [string]$Nombre) {
  $dir = Join-Path $CarpetaEstado 'respaldos'
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $copia = Join-Path $dir ("{0}.{1}" -f $Nombre, (Get-Date -Format 'yyyyMMdd-HHmmss'))
  Copy-Item $Archivo $copia -Force
  # Se guardan las 5 copias más nuevas: son llaves y no deben acumularse.
  Get-ChildItem $dir -Filter "$Nombre.*" | Sort-Object LastWriteTime -Descending | Select-Object -Skip 5 | Remove-Item -Force
  return $copia
}

# Huella corta de un archivo (para saber si cambió). Es un resumen: no deja ver el contenido.
function Huella([string]$Archivo) {
  if (-not (Test-Path $Archivo)) { return 'sin-archivo' }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $b = $sha.ComputeHash([System.IO.File]::ReadAllBytes($Archivo)) } finally { $sha.Dispose() }
  return (($b | Select-Object -First 6 | ForEach-Object { $_.ToString('x2') }) -join '')
}

# El "code=" que devuelve TikTok: acepta la dirección completa o solo el código, y lo decodifica.
function Sacar-CodigoTikTok([string]$Pegado) {
  $t = "$Pegado".Trim()
  if ($t -match '[?&]code=([^&#\s]+)') { $t = $Matches[1] } elseif ($t -match '^code=(.+)$') { $t = $Matches[1] }
  return [System.Uri]::UnescapeDataString($t)
}

# ---------------------------------------------------------------------------------------------------------------------
# Estado: qué pasos ya salieron bien y con qué versión (para no repetirlos si nada cambió)
# ---------------------------------------------------------------------------------------------------------------------
function Leer-Estado {
  $e = @{}
  if (Test-Path $ArchivoEstado) {
    foreach ($l in [System.IO.File]::ReadAllLines($ArchivoEstado)) {
      $p = $l -split '\|'
      if ($p.Count -ge 3) { $e[$p[0]] = @{ Fecha = $p[1]; Version = $p[2] } }
    }
  }
  return $e
}
function Marcar-Hecho([string]$Id, [string]$Version) {
  if ($Ensayo) { return }
  if (-not (Test-Path $CarpetaEstado)) { New-Item -ItemType Directory -Path $CarpetaEstado -Force | Out-Null }
  $e = Leer-Estado
  $e[$Id] = @{ Fecha = (Get-Date -Format 'yyyy-MM-dd HH:mm'); Version = $Version }
  $lineas = foreach ($k in ($e.Keys | Sort-Object)) { "$k|$($e[$k].Fecha)|$($e[$k].Version)" }
  [System.IO.File]::WriteAllLines($ArchivoEstado, [string[]]$lineas)
}
# ¿Hay que correr el paso? Si ya salió bien con la misma versión, pregunta (por defecto no se repite).
function Hace-Falta([string]$Id, [string]$Version, [string]$Que) {
  $e = Leer-Estado
  if ($e.ContainsKey($Id) -and $e[$Id].Version -eq $Version) {
    Bien "$Que ya salió bien el $($e[$Id].Fecha) y no ha cambiado nada desde entonces."
    return (Preguntar '¿Lo repito igual?' $false)
  }
  return $true
}

function Commit-Corto([string]$Carpeta) {
  $sha = & git -C $Carpeta rev-parse --short HEAD 2>$null
  if (-not $sha) { return 'sin-git' }
  return "$sha".Trim()
}

# ---------------------------------------------------------------------------------------------------------------------
# Servidor de Oracle: la misma llave y la misma forma de entrar que usan los instaladores .bat
# ---------------------------------------------------------------------------------------------------------------------
function Preparar-LlaveOracle {
  if ($script:LlavePc) { return }
  $origen = Join-Path $Saas '.oracle\oracle_lion'
  $copia = Join-Path $env:TEMP 'oracle_pendientes_key'
  # OpenSSH de Windows solo acepta llaves que lee únicamente este usuario: se usa una copia propia en %TEMP%.
  if (Test-Path $copia) { & icacls $copia /grant "$($env:USERNAME):F" | Out-Null; Remove-Item $copia -Force }
  Copy-Item $origen $copia -Force
  & icacls $copia /inheritance:r /grant:r "$($env:USERNAME):R" | Out-Null
  $script:LlavePc = $copia
}
function Opciones-Ssh { return @('-i', $script:LlavePc, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=20', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30') }
function En-Oracle([string]$Comando, [switch]$SiempreCorrer, [switch]$Callado) {
  if ($Ensayo -and -not $SiempreCorrer) { Info "(ensayo) haría en el servidor: $Comando"; $script:UltimaSalida = @(); return 0 }
  Preparar-LlaveOracle
  return (Correr 'ssh' (@('-n') + (Opciones-Ssh) + @("ubuntu@$($script:OracleIp)", $Comando)) $null -SiempreCorrer -Callado:$Callado)
}
function Subir-A-Oracle([string]$Archivo) {
  if ($Ensayo) { Info "(ensayo) haría: subir $(Split-Path $Archivo -Leaf) al servidor"; return 0 }
  Preparar-LlaveOracle
  return (Correr 'scp' ((Opciones-Ssh) + @($Archivo, "ubuntu@$($script:OracleIp):~/")) $null -SiempreCorrer)
}

# ---------------------------------------------------------------------------------------------------------------------
# Los pasos
# ---------------------------------------------------------------------------------------------------------------------
function Carpeta-De($Repo) {
  foreach ($c in $Repo.Carpetas) {
    $ruta = if ([System.IO.Path]::IsPathRooted($c)) { $c } else { Join-Path $Docs $c }
    if (Test-Path (Join-Path $ruta '.git')) { return $ruta }
  }
  return $null
}

function Paso-Revisar {
  Titulo 'Paso 1 de 10: revisar carpetas, programas y el servidor (no cambia nada)'
  Info "Carpeta de proyectos: $Docs"
  foreach ($r in $Repos) {
    $dir = Carpeta-De $r
    if (-not $dir) { Parar "No encuentro la carpeta de $($r.Nombre) en $Docs (busqué: $($r.Carpetas -join ', '))." 'Clónalo ahí o dime dónde está, y vuelve a correr.' }
    $url = "$(& git -C $dir config --get remote.origin.url 2>$null)"
    if ($url -notmatch [regex]::Escape($r.Remoto)) { Parar "La carpeta $dir no es el repo $($r.Remoto) (su origen es '$url')." 'Revisa que sea la carpeta correcta.' }
    $r.Dir = $dir
    Bien "$($r.Nombre): $dir"
  }
  $faltan = @('git', 'node', 'ssh', 'scp', 'tar', 'npm') | Where-Object { -not (Tiene-Programa $_) }
  if ($faltan) { Parar "Faltan programas en el PC: $($faltan -join ', ')." 'Son los mismos que ya usan los instaladores .bat. Instálalos y vuelve a correr.' }
  Bien 'Programas: git, node, npm, ssh, scp y tar'
  if (-not (Tiene-Programa 'java') -and -not $env:JAVA_HOME) { Ojo 'No veo Java: el paso 8 (compilar Lion Platform) lo necesita. Si falla ahí, instala Java 21.' }

  $api = (Repo 'api').Dir
  $necesarios = @(
    @{ Ruta = (Join-Path $api '.env.oracle'); Que = 'la IP del servidor (ORACLE_IP)' },
    @{ Ruta = (Join-Path $api '.env.koyeb'); Que = 'las claves de Lion Platform' },
    @{ Ruta = (Join-Path $Saas '.oracle\oracle_lion'); Que = 'la llave para entrar al servidor' },
    @{ Ruta = (Join-Path (Repo 'av').Dir '.env'); Que = 'las llaves de AGentVents' },
    @{ Ruta = (Join-Path (Repo 'jarvis').Dir '.env'); Que = 'las llaves de Jarvis' }
  )
  foreach ($n in $necesarios) {
    if (-not (Test-Path $n.Ruta)) { Parar "Falta $($n.Ruta) ($($n.Que))." 'Ese archivo no va en GitHub: tiene que estar en este PC. Ponlo y vuelve a correr.' }
  }
  Bien 'Archivos de llaves en su lugar (no se muestran)'
  foreach ($l in [System.IO.File]::ReadAllLines((Join-Path $api '.env.oracle'))) { if ($l -match '^\s*ORACLE_IP\s*=\s*(\S+)') { $script:OracleIp = $Matches[1].Trim('"') } }
  if (-not $script:OracleIp) { Parar 'lion-platform-api\.env.oracle no tiene ORACLE_IP.' 'Ponle la línea ORACLE_IP=<ip del servidor> y vuelve a correr.' }

  if ($Ensayo) { Info '(ensayo) no pruebo la conexión con el servidor' }
  else {
    Info "Probando la conexión con el servidor $($script:OracleIp)..."
    if ((En-Oracle 'echo conectado' -Callado) -ne 0) { Parar 'No hay conexión con el servidor de Oracle: no se tocó nada.' 'Revisa el internet del PC y que el servidor esté prendido (en Jarvis: /servidor).' }
    Bien 'El servidor de Oracle contesta'
  }
  Agregar-Resumen 'Revisar' 'Bien' 'Carpetas, programas, llaves y servidor'
}

function Repo([string]$Id) { return ($Repos | Where-Object { $_.Id -eq $Id } | Select-Object -First 1) }

function Paso-Develop {
  Titulo 'Paso 2 de 10: traer develop en los 5 repos'
  $huellaPropia = Huella $PSCommandPath
  foreach ($r in $Repos) {
    $dir = $r.Dir
    Decir "  -> $($r.Nombre)" 'White'
    # Cambios sin guardar en archivos del repo (los .env y los registros no cuentan: no son del repo).
    $sucio = @(& git -C $dir status --porcelain --untracked-files=no 2>$null)
    if ($sucio.Count -gt 0) {
      Ojo "Tiene $($sucio.Count) archivo(s) cambiados en este PC:"
      $sucio | Select-Object -First 10 | ForEach-Object { Info $_ }
      Info 'Para traer develop hay que guardarlos aparte (git stash). Quedan guardados y se recuperan con: git stash pop'
      if (-not (Preguntar '¿Los guardo aparte y sigo?' $false)) { Parar "$($r.Nombre) tiene cambios sin guardar." "Revísalos en $dir (git status) y vuelve a correr." }
      if ((Correr 'git' @('-C', $dir, 'stash', 'push', '-m', "pendientes_pc $(Get-Date -Format 'yyyy-MM-dd HH:mm')") $null) -ne 0) { Parar "No pude guardar aparte los cambios de $($r.Nombre)." "Revísalos en $dir." }
    }
    if ((Correr 'git' @('-C', $dir, 'fetch', 'origin', 'develop') $null -Callado) -ne 0) { Parar "No pude traer develop de GitHub en $($r.Nombre)." 'Revisa el internet y vuelve a correr.' }
    if ((Correr 'git' @('-C', $dir, 'checkout', 'develop') $null -Callado) -ne 0) { Parar "No pude pasar $($r.Nombre) a la rama develop." "En $dir corre: git status" }
    if ((Correr 'git' @('-C', $dir, 'pull', '--ff-only', 'origin', 'develop') $null -Callado) -ne 0) {
      Parar "$($r.Nombre): develop de este PC tiene commits que no están en GitHub, y no se puede juntar solo." "Pídele a Claude que lo revise; no borres nada. Carpeta: $dir"
    }
    $ultimo = "$(& git -C $dir log -1 --format='%h %s' 2>$null)"
    Bien "al día: $ultimo"
  }
  if (-not $Ensayo -and (Test-Path $PSCommandPath) -and (Huella $PSCommandPath) -ne $huellaPropia) {
    Ojo 'Este mismo script se actualizó con develop. Ciérralo y vuelve a darle doble clic para seguir con la versión nueva.'
    Agregar-Resumen 'Traer develop' 'Bien' 'El script cambió: vuelve a abrirlo'
    Mostrar-Resumen
    exit 0
  }
  Agregar-Resumen 'Traer develop' 'Bien' 'Los 5 repos al día'
}

function Paso-Env {
  Titulo 'Paso 3 de 10: revisar el .env de AGentVents (no se muestra ninguna llave)'
  $archivoEnv = Join-Path (Repo 'av').Dir '.env'
  if ($Ensayo) { Info '(ensayo) no hago copia ni cambio el .env' } else { $copia = Respaldar $archivoEnv 'AGentVents.env'; Info "Copia de seguridad del .env: $copia" }

  # SOCIAL_TENANT_ID=1 hacía que el salón y la oficina trabajaran para Mundo Helados (PR 59 de AGentVents).
  $patron = '^\s*SOCIAL_TENANT_ID\s*=\s*["'']?1["'']?\s*$'
  $hay = @([System.IO.File]::ReadAllLines($archivoEnv) | Where-Object { $_ -match $patron }).Count
  if ($hay -eq 0) { Bien 'No tiene SOCIAL_TENANT_ID=1 (bien: el salón y la oficina usan tu negocio Lion)' }
  elseif ($Ensayo) { Info '(ensayo) quitaría la línea SOCIAL_TENANT_ID=1' }
  else { [void](Quitar-Lineas $archivoEnv $patron); Bien 'Quité SOCIAL_TENANT_ID=1: ahora el salón y la oficina usan tu negocio Lion, no Mundo Helados' }

  $claves = Claves-ConValor $archivoEnv
  $faltan = @($LlavesAv | Where-Object { -not $claves.ContainsKey($_.Clave) })
  foreach ($l in $LlavesAv) { if ($claves.ContainsKey($l.Clave)) { Bien "$($l.Clave) está puesta" } }
  if ($faltan.Count -gt 0) {
    foreach ($l in $faltan) { Ojo "Falta $($l.Clave), para $($l.Para)."; Info "Cómo se saca: $($l.Como)" }
    Info 'Las llaves las pones tú en el .env; este script nunca las ve ni las muestra.'
    if (Preguntar '¿Te abro las páginas y el .env en el Bloc de notas para pegarlas ahora?' $false) {
      $faltan | ForEach-Object { $_.Pagina } | Select-Object -Unique | ForEach-Object { Start-Process $_ }
      Info 'Pega cada una como CLAVE=valor en una línea, guarda y cierra el Bloc de notas para seguir.'
      Start-Process notepad.exe -ArgumentList "`"$archivoEnv`"" -Wait
      $claves = Claves-ConValor $archivoEnv
      $faltan = @($LlavesAv | Where-Object { -not $claves.ContainsKey($_.Clave) })
      foreach ($l in $LlavesAv) { if ($claves.ContainsKey($l.Clave)) { Bien "$($l.Clave) está puesta" } }
    }
  }
  if (-not $claves.ContainsKey('YOUTUBE_REFRESH_TOKEN')) { Ojo 'YouTube no está conectado para subir (falta YOUTUBE_REFRESH_TOKEN): el video del día no sube el Short privado.' }
  $detalle = if ($faltan.Count) { "Siguen faltando: $(($faltan | ForEach-Object { $_.Clave }) -join ', ')" } else { 'Llaves completas' }
  Agregar-Resumen '.env de AGentVents' $(if ($faltan.Count) { 'A medias' } else { 'Bien' }) $detalle
}

function Paso-Blog {
  Titulo 'Paso 4 de 10: permiso de Google para el blog'
  $dir = (Repo 'av').Dir
  if ((Claves-ConValor (Join-Path $dir '.env')).ContainsKey('GOOGLE_BLOG_REFRESH_TOKEN')) {
    Bien 'El blog ya tiene su permiso de Google (no se repite)'
    Agregar-Resumen 'Permiso del blog' 'Ya estaba' 'Recuerda apagar las 2 tareas del blog en Cowork'
    return
  }
  Info 'Esto lo haces tú, una sola vez:'
  Info '  1. En Google Cloud (tu cuenta Master Tecno Reparaciones), en APIs y servicios > Biblioteca, habilita:'
  Info '     Google Search Console API, AdSense Management API y Blogger API v3.'
  Info '  2. Después se abre Google en el navegador: entras con la cuenta del blog y aceptas.'
  if (-not (Preguntar '¿Ya habilitaste las 3 API y quieres conectar Google ahora?' $false)) {
    Ojo 'Lo dejé para después: los informes del blog siguen en las tareas de Cowork.'
    Agregar-Resumen 'Permiso del blog' 'Saltado' 'Falta habilitar las 3 API y aceptar en Google'
    return
  }
  try { $ocupado = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue } catch { $ocupado = $null }
  if ($ocupado) { Parar 'El puerto 8765 (el que usa Google para devolver el permiso) está ocupado.' 'Cierra el programa que lo usa o pon otro en BLOG_OAUTH_PUERTO del .env de AGentVents.' }
  Asegurar-Dependencias $dir
  if ((Correr-EnVivo 'node' @('scripts\blogAutorizar.js') $dir) -ne 0) { Parar 'Google no quedó conectado para el blog.' 'Revisa el mensaje de arriba (si dice redirect_uri_mismatch, agrega http://127.0.0.1:8765/ en el cliente OAuth).' }
  Bien 'El blog quedó conectado con Google. Sube a Oracle en el paso 6.'
  Agregar-Resumen 'Permiso del blog' 'Bien' 'Apaga las 2 tareas del blog en Cowork'
}

# Para lo que pide tu mano (navegador, pegar un código): se ve en vivo, sin capturar.
function Correr-EnVivo([string]$Exe, [string[]]$Argumentos, [string]$Carpeta) {
  if ($Ensayo) { Info "(ensayo) haría: $Exe $($Argumentos -join ' ')"; return 0 }
  Anotar "Corro en vivo: $Exe $($Argumentos -join ' ')"
  $antes = Get-Location; Set-Location $Carpeta
  try { & $Exe @Argumentos; $codigo = $LASTEXITCODE } finally { Set-Location $antes }
  if ($null -eq $codigo) { $codigo = 0 }
  return $codigo
}

function Asegurar-Dependencias([string]$Dir) {
  if (Test-Path (Join-Path $Dir 'node_modules\dotenv')) { return }
  Ojo 'AGentVents no tiene sus librerías instaladas en este PC (node_modules).'
  if ($Ensayo) { Info '(ensayo) haría: pnpm install --frozen-lockfile'; return }
  if (-not (Tiene-Programa 'pnpm')) { Parar 'Falta pnpm para instalarlas.' 'Instálalo con: npm install -g pnpm  y vuelve a correr.' }
  if ((Correr 'pnpm' @('install', '--frozen-lockfile') $Dir) -ne 0) { Parar 'No se pudieron instalar las librerías de AGentVents.' "En $Dir corre: pnpm install" }
}

function Paso-TikTok {
  Titulo 'Paso 5 de 10: conectar TikTok para subir borradores'
  $dir = (Repo 'av').Dir
  $archivoEnv = Join-Path $dir '.env'
  $claves = Claves-ConValor $archivoEnv
  if ($claves.ContainsKey('TIKTOK_REFRESH_TOKEN')) { Bien 'TikTok ya está conectado (no se repite)'; Agregar-Resumen 'TikTok' 'Ya estaba' ''; return }
  $base = @('TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_REDIRECT_URI') | Where-Object { -not $claves.ContainsKey($_) }
  if ($base) {
    Ojo "Faltan en el .env los datos de tu app de TikTok: $($base -join ', ')."
    Info 'Salen de developers.tiktok.com > tu app. Sin ellos no se puede conectar.'
    Agregar-Resumen 'TikTok' 'Saltado' "Faltan $($base -join ', ')"
    return
  }
  Info 'Para subir borradores, TikTok tiene que aprobarle a tu app el permiso video.upload (Content Posting API).'
  if (-not (Preguntar '¿TikTok ya te aprobó video.upload?' $false)) {
    Ojo 'Lo dejé para después. Se pide en developers.tiktok.com > tu app > Content Posting API.'
    if (Preguntar '¿Te abro esa página?' $false) { Start-Process 'https://developers.tiktok.com/apps/' }
    Agregar-Resumen 'TikTok' 'Saltado' 'Falta que TikTok apruebe video.upload'
    return
  }
  Asegurar-Dependencias $dir
  if ((Correr 'node' @('scripts\tiktokAutorizar.js') $dir -Callado) -ne 0) { Parar 'No pude armar el enlace de TikTok.' ($script:UltimaSalida -join ' ') }
  $enlace = $script:UltimaSalida | Where-Object { $_ -match '^https://' } | Select-Object -First 1
  $state = ($script:UltimaSalida | Where-Object { $_ -match 'state=(\w+)' } | ForEach-Object { $Matches[1] } | Select-Object -First 1)
  if (-not $enlace) { Parar 'TikTok no dio el enlace para conectar.' ($script:UltimaSalida -join ' ') }
  Info 'Te abro TikTok en el navegador: entra con tu cuenta y acepta.'
  Start-Process $enlace
  Info 'TikTok te devuelve a tu página: copia la dirección completa de la barra del navegador (o solo lo que va después de code=).'
  $pegado = if ($Ensayo) { '' } else { Read-Host '  Pégala aquí' }
  if ($state -and $pegado -match 'state=' -and $pegado -notmatch "state=$state") { Parar 'La dirección que pegaste no es de esta conexión (no coincide el state).' 'Vuelve a correr y usa el enlace nuevo.' }
  $codigo = Sacar-CodigoTikTok $pegado
  if (-not $codigo) { Ojo 'No pegaste nada: TikTok queda para después.'; Agregar-Resumen 'TikTok' 'Saltado' 'No se pegó el código'; return }
  # El token sale del programa y va directo al .env: no se muestra ni queda en el registro.
  if ((Correr 'node' @('scripts\tiktokAutorizar.js', '--code', $codigo) $dir -Callado -SiempreCorrer) -ne 0) {
    Parar 'TikTok no entregó el permiso.' (($script:UltimaSalida | Where-Object { $_ -notmatch 'REFRESH_TOKEN' }) -join ' ')
  }
  $linea = $script:UltimaSalida | Where-Object { $_ -match '^TIKTOK_REFRESH_TOKEN=(.+)$' } | Select-Object -First 1
  if (-not $linea) { Parar 'TikTok respondió, pero sin el permiso.' 'Vuelve a intentarlo en un rato.' }
  [void]($linea -match '^TIKTOK_REFRESH_TOKEN=(.+)$')
  Poner-Clave $archivoEnv 'TIKTOK_REFRESH_TOKEN' $Matches[1].Trim()
  $script:UltimaSalida = @()
  Bien 'TikTok quedó conectado (el permiso dura un año). Sube a Oracle en el paso 6.'
  Agregar-Resumen 'TikTok' 'Bien' 'Conectado para dejar borradores'
}

function Paso-AGentVents {
  Titulo 'Paso 6 de 10: subir AGentVents a Oracle'
  $dir = (Repo 'av').Dir
  $version = "$(Commit-Corto $dir)-$(Huella (Join-Path $dir '.env'))"
  if (-not (Hace-Falta 'agentvents' $version 'La subida de AGentVents')) { Agregar-Resumen 'Subir AGentVents' 'Ya estaba' ''; return }
  Info 'Sube el código y el .env: oficina de las 9 a. m., referentes, analista, blog y ventas (apagadas). Tarda unos minutos.'
  $ok = Correr-Bat (Join-Path $dir 'scripts\windows\mudar_agentvents_oracle.bat') (Join-Path $dir 'scripts\windows\mudar_agentvents_oracle.log') 'LISTO: AGentVents'
  if (-not $ok) { Parar 'La subida de AGentVents no terminó bien. Los informes siguen en el PC.' 'Mira las líneas de arriba (o mudar_agentvents_oracle.log en AGentVents\scripts\windows).' }
  Bien 'AGentVents corre en Oracle'
  Marcar-Hecho 'agentvents' $version
  Agregar-Resumen 'Subir AGentVents' 'Bien' 'Corre en Oracle'

  # La oficina arma el video con FFmpeg: si el servidor no lo tiene, se instala solo con tu sí.
  if ($Ensayo) { Info '(ensayo) revisaría si el servidor tiene FFmpeg'; return }
  [void](En-Oracle 'command -v ffmpeg >/dev/null && echo TIENE_FFMPEG || echo FALTA_FFMPEG' -Callado)
  if ($script:UltimaSalida -contains 'FALTA_FFMPEG') {
    Ojo 'El servidor no tiene FFmpeg, y sin él la oficina no puede armar el video del día.'
    if (Preguntar '¿Lo instalo en el servidor ahora? (sudo apt-get install -y ffmpeg, unos minutos)' $true) {
      if ((En-Oracle 'sudo apt-get install -y -qq ffmpeg >/dev/null && ffmpeg -version | head -1') -ne 0) { Parar 'No se pudo instalar FFmpeg en el servidor.' 'En el servidor corre: sudo apt-get install -y ffmpeg' }
      Bien 'FFmpeg instalado en el servidor'
    } else { Agregar-Resumen 'FFmpeg en Oracle' 'Saltado' 'Sin FFmpeg no sale el video del día' }
  } else { Bien 'El servidor tiene FFmpeg para armar los videos' }
}

function Paso-Llaves {
  Titulo 'Paso 7 de 10: ¿sirven las llaves de Instagram, YouTube y Meta? (no publica nada)'
  $dir = (Repo 'av').Dir
  Asegurar-Dependencias $dir
  $codigo = Correr 'node' @('scripts\revisarLlaves.js') $dir -SiempreCorrer:(-not $Ensayo)
  if ($codigo -eq 0) { Bien 'Las llaves responden'; Agregar-Resumen 'Revisar llaves' 'Bien' '' }
  else {
    # No para: una llave vencida no impide subir Lion Platform ni Jarvis. Arriba dice cuál falla y por qué.
    Ojo 'Alguna llave no sirve (arriba dice cuál y por qué). Sigo con lo demás; esa red queda sin medir hasta arreglarla.'
    Agregar-Resumen 'Revisar llaves' 'A medias' 'Mira cuál falla en el paso 7'
  }
}

function Paso-Lion {
  Titulo 'Paso 8 de 10: subir Lion Platform a Oracle (Centro de mando, Oficina y portada)'
  $api = (Repo 'api').Dir; $web = (Repo 'web').Dir
  $version = "$(Commit-Corto $api)-$(Commit-Corto $web)"
  if (-not (Hace-Falta 'lion' $version 'La subida de Lion Platform')) { Agregar-Resumen 'Subir Lion Platform' 'Ya estaba' ''; return }
  Info 'Compila la API y la web en este PC y las cambia en el servidor (la API se reinicia un momento). Tarda 5 a 10 minutos.'
  $ok = Correr-Bat (Join-Path $api 'scripts\windows\desplegar_oracle.bat') (Join-Path $api 'scripts\windows\desplegar_oracle.log') '(?m)^LISTO\s*$'
  if (-not $ok) { Parar 'La subida de Lion Platform no terminó bien.' 'Mira las líneas de arriba (o desplegar_oracle.log en lion-platform-api\scripts\windows). Si dice FALLO LA COMPILACION, falta Java 21.' }
  Bien 'Lion Platform actualizado en Oracle'
  Marcar-Hecho 'lion' $version
  Agregar-Resumen 'Subir Lion Platform' 'Bien' 'Abre Centro de mando y Oficina de agentes'
}

function Paso-Leo {
  Titulo 'Paso 9 de 10: llave de la Oficina de agentes para Leo Financiero'
  $version = Commit-Corto $Saas
  if (-not (Hace-Falta 'leo' $version 'La llave de Leo')) { Agregar-Resumen 'Llave de Leo' 'Ya estaba' ''; return }
  Info 'Con la misma llave en Leo y en Lion Platform, Leo deja de salir "Sin datos" en la Oficina. Si cambia algo, reinicia Leo un momento.'
  $sh = Join-Path $PSScriptRoot 'llave_oficina_leo.sh'   # si vino suelto, junto a este archivo
  if (-not (Test-Path $sh)) { $sh = Join-Path $Saas 'deploy\oracle\llave_oficina_leo.sh' }
  if (-not (Test-Path $sh)) { Parar 'No encuentro llave_oficina_leo.sh.' 'Ponlo junto a este script y vuelve a correr.' }
  if ((Subir-A-Oracle $sh) -ne 0) { Parar 'No pude subir el script de la llave al servidor.' 'Revisa la conexión y vuelve a correr.' }
  [void](En-Oracle 'tr -d ''\r'' < ~/llave_oficina_leo.sh > ~/.llave_oficina_leo.sh && bash ~/.llave_oficina_leo.sh')
  if (-not $Ensayo -and ($script:UltimaSalida -notcontains 'LISTO_LLAVE_OFICINA')) { Parar 'La llave de Leo no quedó puesta.' 'Mira las líneas de arriba.' }
  Bien 'Leo y Lion Platform tienen la misma llave'
  Marcar-Hecho 'leo' $version
  Agregar-Resumen 'Llave de Leo' 'Bien' 'Leo avisa a la Oficina desde su próximo informe'
}

function Paso-Jarvis {
  Titulo 'Paso 10 de 10: Jarvis en Oracle'
  $dir = (Repo 'jarvis').Dir
  $version = "$(Commit-Corto $dir)-$(Huella (Join-Path $dir '.env'))"
  if (-not (Hace-Falta 'jarvis' $version 'La subida de Jarvis')) { Agregar-Resumen 'Jarvis en Oracle' 'Ya estaba' ''; return }
  Info 'Sube el .env de Jarvis, baja develop en el servidor, lo prende allá y lo quita del PC (así no llegan partes dobles).'
  Info 'Si algo falla, el instalador lo vuelve a prender en el PC para que no quede caído.'
  $ok = Correr-Bat (Join-Path $dir 'deploy\oracle\instalar_jarvis_oracle.bat') (Join-Path $dir 'deploy\oracle\instalar_jarvis_oracle.log') 'LISTO: Jarvis corre'
  if (-not $ok) { Parar 'Jarvis no quedó en Oracle (sigue en el PC).' 'Mira las líneas de arriba (o instalar_jarvis_oracle.log en la carpeta de Jarvis, deploy\oracle).' }
  Bien 'Jarvis corre en Oracle'
  Marcar-Hecho 'jarvis' $version
  Agregar-Resumen 'Jarvis en Oracle' 'Bien' 'Pruébalo con el PC apagado: /servidor'
}

function Mostrar-Resumen {
  Titulo 'Resumen'
  foreach ($r in $script:Resumen) {
    $color = switch ($r.Estado) { 'Bien' { 'Green' } 'Ya estaba' { 'Green' } 'A medias' { 'Yellow' } 'Saltado' { 'Yellow' } default { 'Gray' } }
    Decir ("  {0,-22} {1,-10} {2}" -f $r.Paso, $r.Estado, $r.Detalle) $color
  }
}

function Mostrar-Final {
  Mostrar-Resumen
  Titulo 'Pruebas en vivo (2 minutos)'
  Info '1. Lion Platform: abre Centro de mando y Oficina de agentes: deben salir tus bots.'
  Info '2. Jarvis: apaga el PC (o desconéctalo) y mándale /servidor. Si contesta, ya corre en Oracle.'
  Info '3. Oficina de contenido: mañana a las 9 a. m. te llega el video del día a Telegram.'
  Info '4. Leo: después del informe de las 9 p. m., Leo ya no sale "Sin datos" en la Oficina.'
  Titulo 'Lo que no se hace desde el PC (no está en este script)'
  Info '- Conectar Oracle con Remote Control: claude remote-control en el servidor.'
  Info '- Línea de estados de Bri (5015): escanear el QR de Evolution con ese celular.'
  Info '- Inscripción en Claude Colombia: con las respuestas que ya tienes.'
  Info '- saas-bot privado en GitHub: pregúntale antes a Claude. Hoy el servidor se actualiza solo leyendo el repo público.'
  Write-Host ''
  Bien 'Terminé.'
}

# ---------------------------------------------------------------------------------------------------------------------
# Arranque
# ---------------------------------------------------------------------------------------------------------------------
if ($env:PENDIENTES_SOLO_FUNCIONES -eq '1') { return }   # las pruebas cargan las funciones sin correr los pasos

Anotar '==================== Inicio de pendientes_pc ===================='
if ($Ensayo) { Titulo 'ENSAYO: no baja, no sube ni cambia nada. Solo muestra lo que haría.' }
Paso-Revisar
Paso-Develop
Paso-Env
Paso-Blog
Paso-TikTok
Paso-AGentVents
Paso-Llaves
Paso-Lion
Paso-Leo
Paso-Jarvis
Mostrar-Final
exit 0
