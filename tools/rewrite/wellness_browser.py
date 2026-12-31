"""A disposable website, two accounts and an isolated vision/text model for the journal."""

import argparse
from contextlib import ExitStack
from datetime import date
import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess
from tempfile import TemporaryDirectory

from archive_http import cli
from browser_env import browser_env
from private_fixture import private_peer
from private_models import DOMAIN, MOCK
from private_models_ui import same_origin
from restore import ROOT, database, dump, restore, verify_lab
from roundtrip import clients
from traffic_http import candidate, sql
from wellness_http import (
    ENTRIES, MODELS, OWNER_PREFERENCE, PEER, READER_PREFERENCE, SETTINGS,
    Journal, configure, entry, pins,
)


def seed(db, ids, journals, keys):
    owner, reader = journals
    configure(owner, "mapper", keys["mapper"], True)
    configure(reader, "reader", keys["reader"], False)
    reader.json(SETTINGS, dict(water_goal=1500, preset="custom",
                              preference=READER_PREFERENCE, revision=0), method="PUT")
    today = date.fromisoformat(owner.json(SETTINGS)["today"])
    month = today.strftime("%Y-%m-%d")
    # Keep entry_id and client_id order independent. Leave days without a
    # measurement and include a whole week of unrelated neighbouring dates.
    sql(db, f"""INSERT INTO astering_wellness_entries
        (owner_id,client_id,kind,description,kcal,water_ml,logged_at,local_day)
        SELECT {ids["mapper"]},md5(n::text||k)::uuid,k,
        CASE WHEN k='water' THEN '' ELSE '米饭、蔬菜和豆腐' END,
        CASE WHEN k<>'water' THEN 350 + n*53 % 260 END,
        CASE WHEN k='water' THEN 950 + n * 117 % 1100 ELSE 0 END,
        (date '{month}'-n + time '12:00') AT TIME ZONE 'Asia/Shanghai',date '{month}'-n
        FROM generate_series(1,370) n CROSS JOIN unnest(ARRAY['water','lunch','dinner']) k
        WHERE n%9 NOT IN (2,7) AND (k<>'dinner' OR n%4<>0)""")
    owner.json(ENTRIES, entry("breakfast", month, "00:00", description="全麦吐司、煎蛋和一杯牛奶", kcal=380), status=201)
    reader.json(ENTRIES, entry("water", month, "00:00", water_ml=300, description="散步回来，补一杯水"), status=201)
    return month


def run(args, lab, web, output):
    with database("a") as db, TemporaryDirectory(dir=lab) as work:
        root = Path(work)
        pg, files = root / "pg", root / "files"
        files.mkdir()
        restore(db, pg, dump("reference", pg))
        cli(db, files, "migrate", "up")
        sql(db, "UPDATE users SET timezone='Asia/Shanghai', language='zh-CN', "
                "name=CASE username WHEN 'mapper' THEN '清野' ELSE '小满' END "
                "WHERE username IN ('mapper','reader')")
        ids = {n: int(sql(db, "SELECT id FROM users WHERE username='" + n + "'")) for n in MODELS}
        keys = {n: "synthetic-" + token_hex(24) for n in MODELS}
        credentials = {
            keys["mapper"]: ["owner", MODELS["mapper"], OWNER_PREFERENCE, "zh-Hans"],
            keys["reader"]: ["reader", MODELS["reader"], READER_PREFERENCE, "zh-Hans"],
        }
        docs = dict(keys=json.dumps(credentials).encode(), common=MOCK.read_bytes(), token=b"unused")
        peer = PEER.replace("Fixture rice and tofu", "一小碗米饭、香煎豆腐和时蔬").replace(
            '"Synthetic " + side + " analysis"',
            '("照片太模糊，暂时无法分辨食物。" if mode == "second-look-unknown" '
            'else "Assuming common portions of rice, tofu and greens." if meal["language"] == "en" '
            'else "这餐有主食、豆制品和蔬菜。估算范围受米饭份量和烹调用油影响。")'
        ).replace('"Synthetic " + side + " suggestion"', '"下次可以记下豆腐的块数和大致份量，让估算更贴近实际。"')
        peer = peer.replace(
            'assert meal["language"] == language',
            'assert meal["language"] == ("en" if mode in {"second-look-estimate", "manual-browser"} else language)',
        ).replace(
            'expected_kcal = 540 if description == "Fixture rice and greens" else None',
            'expected_kcal = 610 if mode == "manual-browser" else 540 if description == "Fixture rice and greens" else None',
        ).replace("deadline = time.monotonic() + 8", "deadline = time.monotonic() + 14")
        if args.section == "review":
            peer = peer[:peer.index('        assert "calorie_range"')] + """
        payload = json.loads(user["content"])
        assert side == "owner" and payload["period"] == "month"
        assert payload["focus"] == "想了解饮食规律"
        assert payload["facts"]["include_sleep"]
        assert "data:image/" not in user["content"]
        print("review owner")
        result = {
            "summary": "这个月有些日期只记了一餐。先看有记录的日子，更容易发现自己的节奏。",
            "meals": "记录里常见米饭、蔬菜与豆腐。没有填写的餐次，无法判断吃了什么。",
            "hydration": "几天没有记饮水，可以从记录手边的第一杯开始。",
            "sleep": "已有的睡眠记录较少，还不适合比较长期变化。",
            "outlook": "等积累更多完整记录，再回看工作日与周末的差异。",
            "actions": ["午饭时记一张餐盘照片。", "睡醒后补上前一晚的休息时间。"],
        }
""" + peer[peer.index("        output = json.dumps(result)"):]
        with private_peer(root, DOMAIN, peer, docs) as (host, events, mode):
            with candidate(db, files, WEB_ROOT=str(web), **same_origin(),
                           MODEL_PRIVATE_UPSTREAMS=json.dumps(pins(root, host, ids))) as site:
                with ExitStack() as stack:
                    _, *sessions = clients(site + "/api", ("mapper", "reader"))
                    journals = [Journal(site, stack.enter_context(s), []) for s in sessions]
                    today = seed(db, ids, journals, keys)
                    if args.section == "review":
                        sql(db, f"""INSERT INTO astering_wellness_sleep
                            (owner_id,client_id,kind,start_at,end_at,timezone,local_day,quality,description)
                            SELECT {ids["mapper"]},md5(n::text)::uuid,'night',
                            (date '{today}'-n-1+time '23:35') AT TIME ZONE 'Asia/Shanghai',
                            (date '{today}'-n+time '07:15') AT TIME ZONE 'Asia/Shanghai',
                            'Asia/Shanghai',date '{today}'-n,4,''
                            FROM generate_series(1,35) n WHERE n%3<>0""")
                payload = dict(site=site, password=os.environ["LAB_LOGIN"], width=args.width, today=today,
                               preference=OWNER_PREFERENCE, evidence=str(output))
                if args.section == "journal":
                    payload["model_mode"] = str(mode)
                    source = (ROOT / "tools/rewrite/wellness_browser.mjs").read_text()
                    command = ["node", "--input-type=module", "-e", source]
                else:
                    command = ["node", f"tests/wellness-{args.section}.mjs"]
                subprocess.run(command, cwd=ROOT / "web",
                               env=browser_env(lab, "chromium"), input=json.dumps(payload),
                               text=True, check=True, timeout=180)
                expected = {
                    "journal": [
                        "analysis owner", "analysis reader", "analysis owner", "second look owner",
                        "analysis owner", "second look owner", "analysis owner",
                    ],
                    "review": ["review owner"],
                }
                assert events() == ["ready", *expected.get(args.section, [])]


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--width", type=int, default=1366)
    parser.add_argument("--section", choices=("journal", "rest", "review", "camera"), default="journal")
    args = parser.parse_args()
    verify_lab()
    lab = Path(os.environ["ASTERING_LAB_DIR"]).resolve(strict=True)
    web = args.web.resolve(strict=True)
    assert web == ROOT / "web/dist" or web.is_relative_to(lab)
    assert (web / ".vite/manifest.json").is_file()
    output = args.output.resolve()
    assert output.is_relative_to(lab)
    output.mkdir()
    run(args, lab, web, output)
