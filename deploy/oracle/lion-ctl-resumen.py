"""Arma el JSON del parte diario a partir de lo que junta `lion-ctl.sh resumen` (variables LEADS y LOGS).

LEADS: una línea por bot de Lion Platform: "<nombre>\t<respuesta de /leads>".
LOGS:  una línea por contenedor: "<nombre>\t<frenos bot contra bot en 24 h>\t<estados publicados en 24 h>".
"""
import datetime
import json
import os

ahora = datetime.datetime.now(datetime.timezone.utc)


def reciente(lead):
    t = lead.get("lastActivityAt") or lead.get("lastOutboundMessageAt")
    try:
        return (ahora - datetime.datetime.fromisoformat(str(t).replace("Z", "+00:00"))).total_seconds() < 86400
    except ValueError:
        return False


bots = []
for linea in os.environ.get("LEADS", "").splitlines():
    if "\t" not in linea:
        continue
    nombre, body = linea.split("\t", 1)
    try:
        leads = json.loads(body).get("leads", [])
    except ValueError:
        bots.append({"bot": nombre, "error": "no respondió"})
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

print(json.dumps({"ok": True, "bots": bots, "frenos_bot_contra_bot": frenos, "estados_publicados": estados}, ensure_ascii=False))
