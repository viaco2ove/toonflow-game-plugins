#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""--conn 调试用：从 Toonflow 运行时库读一个故事的全部角色（玩家 + NPC）。

用法：
  python scripts/conn_roles.py --story "末哥超凡公路之诡异降临"
  python scripts/conn_roles.py --story "xxx" --db <db.sqlite>

输出（stdout 只有 JSON，不打印别的，vite 中间件直接原样回给浏览器）：
  {"ok":true,"story":"...","worldId":50,"roles":[{id,name,roleType,description,avatarPath,avatarBgPath,hp,level}, ...]}

角色来源与宿主 buildMiniGameRoleOptions 对齐：
  t_storyWorld.playerRole   → 玩家角色（含 avatarPath / avatarBgPath）
  t_storyWorld.narratorRole → 旁白（无立绘，跳过）
  t_storyWorld.settings     → JSON 里的 roles[] 就是在场 NPC（含立绘）
"""
import argparse
import json
import os
import sqlite3
import sys

DEFAULT_DB = os.path.expandvars(
    r"D:\Users\viaco\tools\Toonflow-game\toonflow-app-run-db\db.sqlite"
)
DEFAULT_UPLOADS = os.path.expandvars(
    r"D:\Users\viaco\tools\Toonflow-game\toonflow-app-run-db\uploads"
)


def load_json(raw):
    if not raw:
        return {}
    try:
        v = json.loads(raw)
        return v if isinstance(v, dict) else {}
    except Exception:
        return {}


def card_of(role):
    return role.get("parameterCardJson") or role.get("parameter_card_json") or {}


def to_number(v, d=0):
    try:
        n = float(v)
        return int(n) if n.is_integer() else n
    except Exception:
        return d


def role_row(r):
    card = card_of(r)
    return {
        "id": str(r.get("id") or r.get("name") or ""),
        "name": str(r.get("name") or r.get("id") or ""),
        "roleType": str(r.get("roleType") or "npc"),
        "description": str(r.get("description") or ""),
        "avatarPath": str(r.get("avatarPath") or ""),
        "avatarBgPath": str(r.get("avatarBgPath") or ""),
        "hp": to_number(card.get("hp"), 0),
        "level": to_number(card.get("level"), 1),
        # ★ 1.3.5：角色自己的音色（宿主 buildMiniGameRoleOptions 目前不转发这几项，
        #   dev 页靠这里补齐；装进 App 后角色音色要走宿主转发或后端按 roleId 取）。
        "voiceMode": str(r.get("voiceMode") or r.get("voice_mode") or ""),
        "voiceReferenceAudioPath": str(
            r.get("voiceReferenceAudioPath") or r.get("voice_reference_audio_path") or ""
        ),
        "voicePresetId": str(r.get("voicePresetId") or r.get("voice_preset_id") or ""),
        "voicePromptText": str(r.get("voicePromptText") or r.get("voice_prompt_text") or ""),
        "voice": str(r.get("voice") or ""),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--story", required=True)
    ap.add_argument("--db", default=os.environ.get("TOONFLOW_DB") or DEFAULT_DB)
    args = ap.parse_args()

    if not os.path.exists(args.db):
        print(json.dumps({"ok": False, "error": "db not found: " + args.db, "roles": []}, ensure_ascii=False))
        return 0

    con = sqlite3.connect("file:" + args.db.replace("\\", "/") + "?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    row = con.execute(
        "select id,name,intro,playerRole,narratorRole,settings from t_storyWorld where name=? order by id desc limit 1",
        (args.story,),
    ).fetchone()
    if row is None:  # 名字不完全一致时退一步做模糊匹配
        row = con.execute(
            "select id,name,intro,playerRole,narratorRole,settings from t_storyWorld where name like ? order by id desc limit 1",
            ("%" + args.story + "%",),
        ).fetchone()
    if row is None:
        print(json.dumps({"ok": False, "error": "story not found: " + args.story, "roles": []}, ensure_ascii=False))
        return 0

    out = []
    player = load_json(row["playerRole"])
    if player:
        out.append(role_row(player))

    settings = load_json(row["settings"])
    for r in settings.get("roles") or []:
        if isinstance(r, dict):
            out.append(role_row(r))

    # 只留有立绘或名字的，且去掉重名
    seen, roles = set(), []
    for r in out:
        key = r["id"] or r["name"]
        if not key or key in seen:
            continue
        seen.add(key)
        roles.append(r)

    # 故事背景：故事模式的开场白（宿主里对应 ctx.globalBackground）
    settings = load_json(row["settings"])
    intro = (settings.get("globalBackground") or row["intro"] or "").strip()

    print(json.dumps(
        {"ok": True, "story": row["name"], "worldId": row["id"], "intro": intro, "roles": roles},
        ensure_ascii=False,
    ))
    return 0


if __name__ == "__main__":
    sys.exit(main())

