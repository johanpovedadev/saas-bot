"""Arma el JSON del parte diario a partir de lo que junta `lion-ctl.sh resumen` (variables LEADS y LOGS).

LEADS: una línea por bot de Lion Platform: "<nombre>\t<respuesta de /leads>".
LOGS:  una línea por contenedor: "<nombre>\t<frenos bot contra bot en 24 h>\t<estados publicados en 24 h>".

Bots apagados a propósito (20 dic 2026): los nombres de bots_apagados.txt (junto a este archivo, o BOTS_APAGADOS) que no
responden salen como "apagado" y no como alarma. En fácil: si el local está cerrado por vacaciones, el vigilante no
avisa que "no abre la puerta". Si un bot de esa lista sí responde, se cuenta normal.
"""
import datetime
import json
import os
import unicodedata

ahora = datetime.datetime.now(datetime.timezone.utc)


def reciente(lead):
    t = lead.get("lastActivityAt") or lead.get("lastOutboundMessageAt")
    try:
        return (ahora - datetime.datetime.fromisoformat(str(t).replace("Z", "+00:00"))).total_seconds() < 86400
    except ValueError:
        return False


def _llano(texto):
    """Minúsculas y sin tildes: "Pescadería Bot" -> "pescaderia bot"."""
    return "".join(c for c in unicodedata.normalize("NFD", str(texto).lower()) if unicodedata.category(c) != "Mn")


def bots_apagados(ruta=None):
    ruta = ruta or os.environ.get("BOTS_APAGADOS") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "bots_apagados.txt")
    try:
        with open(ruta, encoding="utf-8") as f:
            return [_llano(l.strip()) for l in f if l.strip() and not l.strip().startswith("#")]
    except OSError:
        return []


APAGADOS = bots_apagados()


def apagado(nombre):
    n = _llano(nombre)
    return any(a in n for a in APAGADOS)


bots = []
for linea in os.environ.get("LEADS", "").splitlines():
    if "\t" not in linea:
        continue
    nombre, body = linea.split("\t", 1)
    try:
        leads = json.loads(body).get("leads", [])
    except ValueError:
        bots.append({"bot": nombre, "apagado": True} if apagado(nombre) else {"bot": nombre, "error": "no respondió"})
        continue
    hoy = [lead for lead in leads if reciente(lead)]
    bots.append({"bot": nombre, "chats_24h": len(hoy), "interes_alto": sum(1 for lead in hoy if lead.get("intentionLevel") == "HIGH"),
                 "total": len(leads)})

frenos = estados = 0
for linea in os.environ.get("LOGS", "").splitlines():
    partes = linea.split("\t")
    if len(partes) == 3:
        frenos += int(partes[1] or 0)
        estados += int(partes[2] or 0)

# Costo de la IA (dic 2026): historial que deja services/geminiGuard.js por negocio (logs/ai-usage-historial-*.json).
import glob
ayer = (datetime.datetime.now() - datetime.timedelta(days=1)).strftime("%Y-%m-%d")
mes = ayer[:7]
ia = {}
for carpeta in filter(None, os.environ.get("IA_DIRS", "").split(":")):
    for f in glob.glob(os.path.join(carpeta, "ai-usage-historial-*.json")):
        negocio = os.path.basename(f)[len("ai-usage-historial-"):-len(".json")]
        try:
            hist = json.load(open(f))
        except (ValueError, OSError):
            continue
        d = ia.setdefault(negocio, {"negocio": negocio, "ayer_usd": 0.0, "ayer_llamadas": 0, "mes_usd": 0.0})
        for h in hist:
            if h.get("day") == ayer:
                d["ayer_usd"] += float(h.get("costUsd") or 0)
                d["ayer_llamadas"] += int(h.get("calls") or 0)
            if str(h.get("day", "")).startswith(mes):
                d["mes_usd"] += float(h.get("costUsd") or 0)
ia_lista = sorted(({**v, "ayer_usd": round(v["ayer_usd"], 4), "mes_usd": round(v["mes_usd"], 4)} for v in ia.values()), key=lambda x: -x["mes_usd"])

print(json.dumps({"ok": True, "bots": bots, "frenos_bot_contra_bot": frenos, "estados_publicados": estados, "ia": ia_lista}, ensure_ascii=False))
