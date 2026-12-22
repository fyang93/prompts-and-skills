"""Let unittest discover tests in component directories with hyphenated names."""

from pathlib import Path
import unittest


def load_tests(loader, suite, pattern):
    root = Path(__file__).resolve().parent
    for directory in sorted({p.parent for p in root.glob("*/*/test*.py")}):
        suite.addTests(unittest.TestLoader().discover(str(directory), pattern=pattern))
    return suite
