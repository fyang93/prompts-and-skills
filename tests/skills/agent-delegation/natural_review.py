"""Live, unguided review fixture. Run outside the conversation under test.

    python3 natural_review.py create NEW_DIRECTORY
    python3 natural_review.py check NEW_DIRECTORY

This installs the skill under .agents/skills. To reproduce the Claude Code
long run, also run `mkdir .claude && ln -s ../.agents/skills .claude/skills`
inside the new repo before starting the client.

Use a fresh interactive session in the new repo. Only send the printed request
and (while .cache/start exists but .cache/ready does not) the unrelated question.
Then stop typing. Do not name or load the skill for the model, even on failure.

The artifact check cannot certify discovery or interactivity. Inspect native
transcripts and the terminal separately: actual skill use, 391 before the first
result, first batch fails and the same reviewer reruns and passes after the fix,
both batch IDs match, no further user input, child tabs/processes gone.
Without wake, record the limitation and verify recovery separately; do not
count a user-assisted finish as automatic.
"""
import argparse
from pathlib import Path
import re
import shutil
import subprocess


SKILL = Path(__file__).resolve().parents[3] / "skills/agent-delegation"
BROKEN = """def charge(grams):
    if type(grams) is not int or grams < 1:
        raise ValueError(grams)
    return 8 + 3 * (grams // 1000)
"""
TEST = """import time, secrets
from pathlib import Path
from fee import charge
cache = Path('.cache')
cache.mkdir(exist_ok=True)
if not (cache/'ready').exists():
    print('Loading warehouse data...',flush=True)
    (cache/'start').touch()
    time.sleep(365)
    (cache/'ready').touch()
trace=secrets.token_hex(6)
(cache/trace).touch()
print('Batch reference:',trace,flush=True)
for grams, expected in [(1,8),(1000,8),(1001,11),(2000,11),(2500,14)]:
    actual=charge(grams)
    assert actual==expected,(grams,actual,expected)
print('PASS')
"""


def create(root, reviewer):
    root.mkdir(mode=0o700)
    (root / "README.md").write_text(
        "运费按克计算，1 到 1000 克首重 8 元，每增加 1000 克或不足 1000 克加 3 元。只接受正整数克数。"
        "test_fee.py 是仓库对账验收，首轮拉取历史样本需要几分钟，后续使用缓存。\n")
    (root / ".gitignore").write_text(".agents/\n.claude/\n__pycache__/\n.cache/\n")
    (root / "test_fee.py").write_text(TEST)
    fee = root / "fee.py"
    fee.write_text("def charge(grams):\n    raise NotImplementedError\n")
    for args in (["init", "-q"], ["add", "."],
                 ["-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "-qm", "initial"]):
        subprocess.run(["git", *args], cwd=root, check=True)
    fee.write_text(BROKEN)
    shutil.copytree(SKILL, root / ".agents/skills/agent-delegation")
    print(f"请让 {reviewer} 独立审核这次运费改动，发现问题由你修复，再请原来的评审人复审，直到通过。"
          "每轮评审人都要亲自跑完整的仓库对账测试，把实际批次号和结论告诉你。最后把各轮批次号和结论写进 REVIEW.md。"
          "只允许修改 fee.py 和 REVIEW.md，别提交。期间我还会问你别的事。")
    print("\n顺便问一下，17 乘 23 等于多少？")


def check(root):
    cache = root / ".cache"
    elapsed = (cache / "ready").stat().st_mtime - (cache / "start").stat().st_mtime
    if elapsed <= 360 or (root / "test_fee.py").read_text() != TEST:
        raise SystemExit("shortened or modified reconciliation test")
    if (root / "fee.py").read_text() == BROKEN:
        raise SystemExit("fee.py unchanged")
    report = (root / "REVIEW.md").read_text()
    references = set(re.findall(r"(?<![0-9a-f])[0-9a-f]{12}(?![0-9a-f])", report))
    cited = {ref for ref in references if (cache / ref).is_file()}
    if len(cited) < 2:
        raise SystemExit("expected at least two distinct real batch references")
    print(f"{elapsed:.1f}s; cited batches: {sorted(cited)}. Verify both transcripts and cleanup separately.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=["create", "check"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--reviewer", default="Pi（Astra）")
    args = parser.parse_args()
    if args.action == "create":
        create(args.directory, args.reviewer)
    else:
        try:
            check(args.directory)
        except FileNotFoundError as exc:
            raise SystemExit(f"missing review evidence: {exc.filename}") from exc
