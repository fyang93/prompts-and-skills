"""Same observable user-input contract in both terminal integration tests."""
import time


def check_drafts(parent, call, text, key, screen, focused, task):
    def expect(pane, value):
        deadline = time.monotonic() + 5
        while value not in screen(pane):
            if time.monotonic() > deadline:
                raise AssertionError(f"{pane}: missing draft {value!r}")
            time.sleep(.05)
        assert focused() == parent, "delegation changed the active pane"

    def draft(pane, first):
        text(pane, first)
        key(pane, "shift+enter")
        text(pane, "LEFT_RIGHT")
        for _ in "RIGHT":
            key(pane, "left")
        expect(pane, first + "\nLEFT_RIGHT")

    draft(parent, "Parent draft")
    kept = call("run", "--keep", "--label", "Review", "--task", "Briefly acknowledge the first probe.")
    child = kept["pane"]
    assert kept["status"] == "result_candidate" and kept["cleanup"] == "kept"
    text(parent, "A")
    expect(parent, "Parent draft\nLEFT_ARIGHT")
    draft(child, "Child draft")
    job = call("ask", kept["receipt"], "--async", "--task", task)
    assert job["status"] == "submitted" and job["pane"] == child
    text(child, "B")
    text(parent, "C")
    follow = call("collect", job["receipt"])
    assert follow["status"] == "result_candidate" and follow["pane"] == child
    assert follow["cleanup"] == "kept" and follow["reason"] == "draft_present"
    assert call("close", follow["receipt"], code=1)["reason"] == "draft_present"
    text(child, "D")
    expect(child, "Child draft\nLEFT_BDRIGHT")
    expect(parent, "Parent draft\nLEFT_ACRIGHT")
    key(child, "ctrl+c")
    assert call("close", follow["receipt"])["status"] == "closed"
    text(parent, "E")
    expect(parent, "Parent draft\nLEFT_ACERIGHT")
    key(parent, "ctrl+c")
    return follow
