import json
import re
import subprocess
import unicodedata
import unittest
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
REQUIRED_DOCS = (
    "AGENTS.md",
    "README.md",
    "TASKS.md",
    "PROJECT_STATUS.md",
    "docs/ARCHITECTURE.md",
    "docs/DECISIONS.md",
    "docs/DATA_SOURCES.md",
    "docs/SECURITY.md",
    "docs/TESTING.md",
    "docs/EVALUATION.md",
    "docs/DEPLOYMENT.md",
)
PHASE_SIZES = (7, 9, 10, 9, 9, 5, 7, 5, 9, 9, 10)


class A01FeasibilityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        roadmap = (ROOT / "TASKS.md").read_text(encoding="utf-8")
        cls.milestones = [
            [cell.strip() for cell in line.strip("|").split("|")]
            for line in roadmap.splitlines()
            if re.match(r"^\| [A-K]\d{2} \|", line)
        ]

    def test_initial_documents_exist(self):
        for name in REQUIRED_DOCS:
            with self.subTest(path=name):
                self.assertTrue((ROOT / name).read_text(encoding="utf-8").startswith("# "))

    def test_local_links_and_heading_anchors_resolve(self):
        for name in REQUIRED_DOCS:
            document = ROOT / name
            contents = document.read_text(encoding="utf-8")
            for link in re.findall(r"\[[^\]\n]+\]\(([^)\n]+)\)", contents):
                parts = urlsplit(link)
                if parts.scheme or parts.netloc:
                    continue
                with self.subTest(document=name, link=link):
                    target = document.parent / unquote(parts.path) if parts.path else document
                    self.assertTrue(target.is_file(), f"Missing link target {target}")
                    if parts.fragment and target.suffix == ".md":
                        headings = re.findall(
                            r"^#{1,6} (.+)$",
                            target.read_text(encoding="utf-8"),
                            re.MULTILINE,
                        )
                        anchors = {
                            re.sub(r"[^\w -]", "", heading.lower()).replace(" ", "-")
                            for heading in headings
                        }
                        self.assertIn(unquote(parts.fragment), anchors)

    def test_roadmap_contains_every_milestone_in_order(self):
        expected = [
            f"{phase}{number:02}"
            for phase, size in zip("ABCDEFGHIJK", PHASE_SIZES, strict=True)
            for number in range(1, size + 1)
        ]
        self.assertEqual([entry[0] for entry in self.milestones], expected)

    def test_milestone_dependencies_point_to_earlier_entries(self):
        seen = set()
        for milestone, _, dependencies, *_ in self.milestones:
            with self.subTest(milestone=milestone):
                if milestone == "A01":
                    self.assertEqual(dependencies, "—")
                else:
                    self.assertRegex(dependencies, r"^[A-K]\d{2}(, [A-K]\d{2})*$")
                    self.assertLessEqual(set(dependencies.split(", ")), seen)
                seen.add(milestone)

    def test_milestones_have_tasks_tests_acceptance_and_status(self):
        statuses = {"Pending", "In progress", "Blocked", "Completed"}
        for entry in self.milestones:
            with self.subTest(milestone=entry[0]):
                self.assertEqual(len(entry), 7)
                self.assertTrue(all(entry))
                self.assertIn(entry[-1], statuses)

    def test_python_offsets_slice_the_original_text_in_javascript(self):
        original = "🚀 Cafe\u0301 and Straße"
        passages = ["🚀", "Cafe\u0301", "Straße"]
        spans = []
        for passage in passages:
            start = original.index(passage)
            end = start + len(passage)
            spans.append([len(original[:index].encode("utf-16-le")) // 2 for index in (start, end)])

        self.assertEqual(spans, [[0, 2], [3, 8], [13, 19]])
        self.assertEqual(
            [unicodedata.normalize("NFC", passage).casefold() for passage in passages],
            ["🚀", "café", "strasse"],
        )
        script = """
const { readFileSync } = require('node:fs')
const { original, spans } = JSON.parse(readFileSync(0, 'utf8'))
const passages = spans.map(([start, end]) => original.slice(start, end))
process.stdout.write(JSON.stringify(passages))
"""
        result = subprocess.run(
            ["node", "--input-type=commonjs", "-e", script],
            input=json.dumps({"original": original, "spans": spans}),
            capture_output=True,
            encoding="utf-8",
            check=True,
            timeout=5,
        )
        self.assertEqual(json.loads(result.stdout), passages)


if __name__ == "__main__":
    unittest.main()
