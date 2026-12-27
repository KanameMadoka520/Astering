"""Produce the Astering knowledge-page review with local, explicitly selected screenshots."""
from pathlib import Path
import argparse
import hashlib
import json

from album import render

HERE = Path(__file__).resolve().parent


def imprint(document: str) -> str:
    # Preserve the shared reader's CSP hash, script, controls and chapter markup.
    substitutions = {
        'Astering 3.0 · 界面核阅': 'Astering 3.0 · 知识与记录',
        '03　/　DESIGN REVIEW': '03　/　FIELD LOG',
        '界面核阅<span>手册</span>': '知识与<span>记录</span>',
        '从工作台进入看板，换到小屏幕，再把文字放大。': '从语音笔记到星图书库，再到对外公开的日程，分别查看大屏与小屏上的阅读、检索和分享体验。',
        '人物、任务与会话均为合成数据': '人物、内容与日程均为合成数据',
        '工作台、看板与星图沿用 Astering 的品牌和项目数据。登录页采用 YHMX 的雪线观测站画面，经过裁切并叠加表单。工作台微缩建筑使用其 MIT 许可的程序几何。':
            '笔记首页的记录仪插画用 YHMX 的 MIT 许可程序模型在本地重新渲染，替换了机身、显示器与纸带文字。书库与公开页图案由 Astering 绘制。',
        '图像采用 CC BY-NC 4.0，含人工智能辅助创作的场景。': '视觉素材采用 CC BY-NC 4.0。',
        '</style>': '''
/* Four destinations fit two rows in portrait orientation. */
.cover{background:radial-gradient(ellipse at 82% 55%,#f0f7f5,transparent 55%),#fff}
.stamp{letter-spacing:.08em}
main section:nth-child(2) header b{background:#152d40;color:#afffe9}
main section:nth-child(3) header b{background:#d6e5f1;color:#10273d}
main section:nth-child(4) header b{background:#3b254f;color:#ffddbb}
@media screen and (max-width:640px) and (min-height:520px) {
  nav .wrap{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
  nav a{white-space:normal;min-height:44px;font-size:.92rem;padding:4px 10px}
  section{scroll-margin-top:94px}
}
@media print{.cover{background:white}}
</style>''',
    }
    for old, new in substitutions.items():
        if document.count(old) != 1:
            raise ValueError('Check the current offline reader before rendering')
        document = document.replace(old, new)
    return document


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--board', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    if args.output.name != 'knowledge-review.html' or args.output.is_symlink():
        parser.error('Choose a regular file named knowledge-review.html')
    root = args.board.resolve(strict=True)
    plates = json.loads((HERE / 'knowledge.json').read_text(encoding='utf-8'))
    payload = imprint(render(plates, {'board': root})).encode('utf-8')
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_bytes(payload)
    print(f'{args.output.name}: {len(payload):,} bytes, SHA-256 {hashlib.sha256(payload).hexdigest()}')


if __name__ == '__main__':
    main()
