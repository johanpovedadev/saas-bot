"""Reels de prueba de hoy, tal como los ve AGentVents (1 ene 2027). Lo llama `lion-ctl.sh reels`.

En fácil: Jarvis decía "no se ha publicado nada hoy" mirando solo la bandeja, y los reels que ya salieron se van de la
bandeja. Este script lee los mismos archivos que usa la agenda de AGentVents (qué tocaba hoy, qué salió y con qué id de
Instagram, qué espera la voz, qué se frenó) y se lo entrega a Jarvis en JSON. Así Jarvis responde con datos y no de
memoria.

Técnico: lector de solo lectura (read-only) del estado de `services/publisher/reelsProgramados.js`:
  - data/programados/estado.json        claves "AAAA-MM-DD HH:MM video" -> {publicado, frenado, sinVozAvisado, ...}
  - data/programados/seleccion/DIA.json lo que escogió el escogedor a las 6:40 (video, hora, puntaje, porque)
  - contenido/programados/plan.json     la agenda base; las filas con "fijo": true salen sí o sí a su hora
  - data/publicar/pendientes            la bandeja: reels listos (con su .prueba) que esperan su hora
La agenda de hoy se arma igual que `agendaEfectiva` de AGentVents: selección del día si existe (si no, el plan) y las
filas fijas toman el lugar de la misma hora. No escribe nada, no llama a Meta y no gasta IA.
Truco para recordarlo: "el cartero anota en su libreta; Jarvis solo lee la libreta".

Uso: python3 lion-ctl-reels.py <carpeta de agentvents> [AAAA-MM-DD] [HH:MM]   (fecha y hora de Bogotá; por defecto, ahora)
"""
import datetime
import json
import os
import re
import sys

BOGOTA = datetime.timezone(datetime.timedelta(hours=-5))
VIDEO = re.compile(r"^[a-z0-9-]+$")
DIA = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HORA = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
MEDIA = re.compile(r"\.(mp4|mov)$", re.I)


def leer_json(ruta, defecto):
    try:
        with open(ruta, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return defecto


def fila_ok(r):
    return isinstance(r, dict) and VIDEO.match(str(r.get("video") or "")) and DIA.match(str(r.get("dia") or "")) \
        and HORA.match(str(r.get("hora") or ""))


def leer_env(ruta, claves):
    """Solo las variables pedidas (el .env tiene llaves: nunca se lee ni se imprime lo demás)."""
    vals = {}
    try:
        with open(ruta, encoding="utf-8") as f:
            for linea in f:
                k, _, v = linea.strip().partition("=")
                if k in claves:
                    vals[k] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    return vals


def agenda_de_hoy(plan, seleccion, dia):
    """Igual que agendaEfectiva de AGentVents, pero solo para hoy."""
    fijos = [r for r in plan if r.get("fijo") is True and r["dia"] == dia]
    if seleccion is not None:
        base = [{"video": r.get("video"), "dia": dia, "hora": r.get("hora"), "puntaje": r.get("puntaje"),
                 "porque": r.get("porque")} for r in seleccion.get("reels", [])]
        base = [r for r in base if fila_ok(r)]
    else:
        base = [r for r in plan if r.get("fijo") is not True and r["dia"] == dia]
    horas_fijas = {f["hora"] for f in fijos}
    filas = [r for r in base if r["hora"] not in horas_fijas] + [{**f, "fijo_por_johan": True} for f in fijos]
    return sorted(filas, key=lambda r: r["hora"])


def estado_de(fila, e, hora_ahora):
    if e.get("publicado"):
        return "publicado"
    if e.get("frenado"):
        return "frenado"
    if fila["hora"] > hora_ahora:
        return "esperando_su_hora"
    if e.get("sinVozAvisado"):
        return "esperando_la_voz"
    return "por_salir"  # la hora ya pasó: la agenda lo sube en su próxima vuelta (cada 15 min)


def bandeja(carpeta):
    pend = os.path.join(carpeta, "data", "publicar", "pendientes")
    try:
        archivos = sorted(f for f in os.listdir(pend) if MEDIA.search(f))
    except OSError:
        return None
    prueba = [f for f in archivos if os.path.exists(os.path.join(pend, MEDIA.sub("", f) + ".prueba"))]
    return {"videos": len(archivos), "reels_de_prueba_listos": len(prueba), "otros": len(archivos) - len(prueba)}


def resumen(carpeta, dia, hora_ahora):
    if not os.path.isdir(carpeta):
        return {"ok": False, "error": f"no encuentro AGentVents en {carpeta}"}
    try:
        estado = leer_json(os.path.join(carpeta, "data", "programados", "estado.json"), {})
        plan_crudo = leer_json(os.path.join(carpeta, "contenido", "programados", "plan.json"), {})
        seleccion = leer_json(os.path.join(carpeta, "data", "programados", "seleccion", f"{dia}.json"), None)
    except ValueError as e:
        return {"ok": False, "error": f"un archivo de la agenda está dañado: {e}"}
    plan = [r for r in (plan_crudo.get("reels") or []) if fila_ok(r)]
    filas = agenda_de_hoy(plan, seleccion, dia)

    hoy = []
    vistos = set()
    for f in filas:
        e = estado.get(f"{dia} {f['hora']} {f['video']}") or {}
        vistos.add(f"{dia} {f['hora']} {f['video']}")
        item = {"hora": f["hora"], "video": f["video"], "estado": estado_de(f, e, hora_ahora)}
        if e.get("publicado") and e["publicado"] != "ok":
            item["id_instagram"] = str(e["publicado"])
        if e.get("frenado"):
            item["motivo"] = str(e["frenado"])[:200]
        for k in ("porque", "puntaje", "fijo_por_johan"):
            if f.get(k) is not None:
                item[k] = f[k]
        hoy.append(item)
    # Lo que salió hoy aunque ya no esté en la agenda (por ejemplo, si se volvió a escoger con --rehacer).
    for k, e in estado.items():
        partes = k.split(" ")
        if k.startswith("_") or len(partes) != 3 or partes[0] != dia or k in vistos or not (e or {}).get("publicado"):
            continue
        hoy.append({"hora": partes[1], "video": partes[2], "estado": "publicado", "fuera_de_la_agenda": True})
    hoy.sort(key=lambda x: x["hora"])

    antes = []
    d0 = datetime.date.fromisoformat(dia)
    for k, e in estado.items():
        partes = k.split(" ")
        if k.startswith("_") or len(partes) != 3 or not DIA.match(partes[0]) or not (e or {}).get("publicado"):
            continue
        if 1 <= (d0 - datetime.date.fromisoformat(partes[0])).days <= 3:
            antes.append({"dia": partes[0], "hora": partes[1], "video": partes[2]})
    antes.sort(key=lambda x: (x["dia"], x["hora"]), reverse=True)

    env = leer_env(os.path.join(carpeta, ".env"), {"REELS_PROGRAMADOS_AUTO", "SELECTOR_REELS"})
    return {
        "ok": True, "dia": dia, "hora_bogota": hora_ahora,
        "agenda_en_pausa": env.get("REELS_PROGRAMADOS_AUTO") == "0",
        "escogedor": env.get("SELECTOR_REELS") or "avisar",
        "escogio_hoy": seleccion is not None,
        "hoy": hoy,
        "publicados_dias_anteriores": antes[:9],
        "bandeja": bandeja(carpeta),
    }


def main(argv):
    if len(argv) < 2:
        print(json.dumps({"ok": False, "error": "falta la carpeta de AGentVents"}))
        return 1
    ahora = datetime.datetime.now(BOGOTA)
    dia = argv[2] if len(argv) > 2 and DIA.match(argv[2]) else ahora.strftime("%Y-%m-%d")
    hora = argv[3] if len(argv) > 3 and HORA.match(argv[3]) else ahora.strftime("%H:%M")
    r = resumen(argv[1], dia, hora)
    print(json.dumps(r, ensure_ascii=False))
    return 0 if r.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
