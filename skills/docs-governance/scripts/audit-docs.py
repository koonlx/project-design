#!/usr/bin/env python3
"""문서 역할·링크·이력을 검사해 자동으로 확인할 수 있는 무결성 오류를 찾습니다."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

from markdown_links import (
    markdown_link_targets,
    normalize_link_target,
    without_fenced_code,
)

DEFAULT_ROLES = {
    "constitution": "CLAUDE.md",
    "map": "CLAUDE_MAP.md",
    "status": "PROJECT_STATUS.md",
    "history": "PROJECT_LOG.md",
    "history_archive": "PROJECT_LOG.archive.md",
    "agents": "AGENTS.md",
    "context": "CONTEXT.md",
    "contract": "CONTRACT.md",
    "tests": "TESTS.md",
    "regression": "REGRESSION.md",
    "adr_dir": "docs/adr",
    "adr_index": "docs/adr/README.md",
}
ENTRY_RE = re.compile(
    r"^## \[(?P<date>\d{4}-\d{2}-\d{2})\]\s+(?P<type>[^|\n]+?)\s*\|\s*(?P<summary>[^\n]+)$",
    re.MULTILINE,
)
CODE_PATH_RE = re.compile(r"`([^`\n]+)`")
TEST_ID_RE = re.compile(r"\bTEST-[A-Z0-9][A-Z0-9-]*\b")
ADR_TARGET_RE = re.compile(r"\b(?:ADR-)?\d{3,4}-[a-z0-9-]+\.md\b", re.IGNORECASE)
ADR_INLINE_SUCCESSOR_RE = re.compile(
    r"(?im)^(?:[-*]\s+)?(?:\*\*(?:status|状态)\*\*|(?:status|状态))\s*[:：]\s*`?superseded`?\s+by\s+(ADR-\d{3,4})\s*$"
)
IGNORED_DIRS = {".git", ".governance", ".venv", "node_modules", "vendor", "__pycache__", ".build", "build", "DerivedData"}
IGNORED_REFERENCE_MARKERS = ("*", "{", "}", "<", ">", "…", "...")
GIT_TIMEOUT_SECONDS = 5


class Report:
    def __init__(self) -> None:
        self.failures = 0

    def section(self, title: str) -> None:
        print(f"\n[{title}]")

    def ok(self, message: str) -> None:
        print(f"  ✓ {message}")

    def warn(self, message: str) -> None:
        print(f"  주의: {message}")

    def fail(self, message: str) -> None:
        self.failures += 1
        print(f"  ✗ {message}")


class KoreanHelpFormatter(argparse.HelpFormatter):
    def _format_usage(self, usage, actions, groups, prefix=None):
        if prefix in (None, "usage: "):
            prefix = "사용법: "
        return super()._format_usage(usage, actions, groups, prefix)


def diagnostic(value: object) -> str:
    return repr(str(value))


def resolved_within_root(root: Path, path: Path) -> Path | None:
    try:
        candidate = path.resolve()
    except (OSError, ValueError, RuntimeError):
        return None
    if root == candidate or root in candidate.parents:
        return candidate
    return None


def read_utf8(path: Path, report: Report, label: str) -> str | None:
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        report.fail(f"{label}을 UTF-8 일반 파일로 읽을 수 없습니다: {diagnostic(path)}")
        return None


def load_custom_roles(root: Path, report: Report) -> tuple[dict[object, object], bool]:
    mapping_path = root / ".governance" / "docs-map.json"
    mapping_present = mapping_path.exists() or mapping_path.is_symlink()
    mapping_source = (
        resolved_within_root(root, mapping_path) if mapping_present else None
    )
    if mapping_present and (mapping_source is None or not mapping_source.is_file()):
        report.fail(
            ".governance/docs-map.json은 저장소 안에 있는 일반 파일이어야 합니다"
        )
        return {}, False
    if mapping_source is None:
        return {}, False
    try:
        loaded = json.loads(mapping_source.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        report.fail(f".governance/docs-map.json을 읽을 수 없습니다: {diagnostic(exc)}")
        return {}, False
    if not isinstance(loaded, dict):
        report.fail(".governance/docs-map.json은 역할을 저장소 상대 경로에 연결하는 객체여야 합니다")
        return {}, False
    return loaded, True


def apply_custom_roles(
    root: Path,
    roles: dict[str, str],
    custom: dict[object, object],
    report: Report,
) -> None:
    for role, value in custom.items():
        if role not in roles or not isinstance(value, str) or not value.strip():
            report.fail(
                f"잘못된 문서 역할 매핑입니다: {diagnostic(role)} -> {diagnostic(value)}"
            )
            continue
        if Path(value).is_absolute():
            report.fail(
                "문서 역할 경로는 저장소 기준 상대 경로여야 합니다: "
                f"{diagnostic(role)} -> {diagnostic(value)}"
            )
            continue
        if resolved_within_root(root, root / value) is None:
            report.fail(
                "문서 역할 경로가 프로젝트 최상위 폴더 밖을 가리킵니다: "
                f"{diagnostic(role)} -> {diagnostic(value)}"
            )
            continue
        if not (root / value).exists():
            report.fail(
                "매핑된 문서 원본이 없습니다: "
                f"{diagnostic(role)} -> {diagnostic(value)}"
            )
            continue
        roles[role] = value


def validate_role_targets(root: Path, roles: dict[str, str], report: Report) -> None:
    for role, value in tuple(roles.items()):
        resolved = resolved_within_root(root, root / value)
        if resolved is None:
            report.fail(
                "문서 역할 경로가 프로젝트 최상위 폴더 밖으로 해석됩니다: "
                f"{diagnostic(role)} -> {diagnostic(value)}"
            )
            roles[role] = f".governance/invalid-role/{role}"
            continue
        if resolved.exists() and role == "adr_dir" and not resolved.is_dir():
            report.fail(
                "디렉터리 문서 역할이 디렉터리가 아닌 경로를 가리킵니다: "
                f"{diagnostic(role)} -> {diagnostic(value)}"
            )
            roles[role] = f".governance/invalid-role/{role}"
        elif resolved.exists() and role != "adr_dir" and not resolved.is_file():
            report.fail(
                "파일 문서 역할이 파일이 아닌 경로를 가리킵니다: "
                f"{diagnostic(role)} -> {diagnostic(value)}"
            )
            roles[role] = f".governance/invalid-role/{role}"


def load_roles(root: Path, report: Report) -> dict[str, str]:
    roles = dict(DEFAULT_ROLES)
    custom, mapping_loaded = load_custom_roles(root, report)
    apply_custom_roles(root, roles, custom, report)
    validate_role_targets(root, roles, report)
    if mapping_loaded:
        report.ok(
            "사용자 지정 문서 역할 지도(.governance/docs-map.json)를 읽었습니다"
        )
    return roles


def role_path(root: Path, roles: dict[str, str], role: str) -> Path:
    return root / roles[role]


def markdown_files(root: Path, report: Report) -> list[Path]:
    result: list[Path] = []
    for path in root.rglob("*.md"):
        relative = path.relative_to(root)
        if any(part in IGNORED_DIRS for part in relative.parts):
            continue
        resolved = resolved_within_root(root, path)
        if resolved is None:
            report.fail(
                "Markdown 원본 경로가 프로젝트 최상위 폴더 밖으로 해석됩니다: "
                f"{diagnostic(relative)}"
            )
            continue
        if not resolved.is_file():
            report.fail(
                f"Markdown 원본이 일반 파일이 아닙니다: {diagnostic(relative)}"
            )
            continue
        if read_utf8(resolved, report, "Markdown 원본") is None:
            continue
        result.append(resolved)
    return sorted(set(result))


def event_contents(text: str) -> list[str]:
    matches = list(ENTRY_RE.finditer(text))
    result: list[str] = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        result.append(text[match.start() : end].strip())
    return result


def run_git(
    root: Path, arguments: list[str]
) -> subprocess.CompletedProcess[str] | None:
    try:
        return subprocess.run(
            ["git", *arguments],
            cwd=root,
            text=True,
            capture_output=True,
            check=False,
            timeout=GIT_TIMEOUT_SECONDS,
        )
    except (OSError, subprocess.SubprocessError):
        return None


def resolve_within_root(root: Path, base: Path, target: str) -> Path | None:
    return resolved_within_root(root, base / target)


def resolve_target(root: Path, source: Path, target: str) -> Path | None:
    if target.startswith("/"):
        return resolve_within_root(root, root, target.lstrip("/"))
    return resolve_within_root(root, source.parent, target)


def check_markdown_links(root: Path, files: list[Path], report: Report) -> None:
    broken: list[str] = []
    for source in files:
        if "templates" in source.relative_to(root).parts:
            continue
        text = source.read_text(encoding="utf-8")
        for raw in markdown_link_targets(text):
            target = normalize_link_target(raw)
            if target is None:
                continue
            resolved = resolve_target(root, source, target)
            if resolved is None or not resolved.exists():
                broken.append(
                    f"{diagnostic(source.relative_to(root))} -> {diagnostic(target)}"
                )
    if broken:
        for item in sorted(set(broken)):
            report.fail(f"끊어진 Markdown 링크입니다: {item}")
    else:
        report.ok("모든 내부 Markdown 링크가 연결됩니다")


def plausible_code_path(value: str) -> bool:
    if any(marker in value for marker in IGNORED_REFERENCE_MARKERS):
        return False
    if any(character.isspace() for character in value):
        return False
    if value.startswith(("http://", "https://", "$", ".governance/")):
        return False
    if re.fullmatch(r"/[a-z0-9-]+", value):
        return False
    return "/" in value


def plausible_deletion_path(value: str) -> bool:
    if any(marker in value for marker in IGNORED_REFERENCE_MARKERS):
        return False
    if any(character.isspace() for character in value):
        return False
    if value.startswith(("//", "$", ".governance/")):
        return False
    if re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:", value):
        return False
    path = Path(value.replace("\\", "/"))
    return (
        value not in {"", ".", ".."}
        and not path.is_absolute()
        and ".." not in path.parts
    )


def check_spine_paths(root: Path, roles: dict[str, str], report: Report) -> None:
    broken: list[str] = []
    for role in (
        "constitution",
        "map",
        "agents",
        "context",
        "contract",
        "tests",
        "regression",
    ):
        source = role_path(root, roles, role)
        if not source.exists():
            continue
        source_text = read_utf8(source, report, f"{role} 역할 문서")
        if source_text is None:
            continue
        text = without_fenced_code(source_text)
        for value in CODE_PATH_RE.findall(text):
            if not plausible_code_path(value):
                continue
            resolved = resolve_within_root(root, root, value)
            if resolved is None or not resolved.exists():
                broken.append(
                    f"{diagnostic(source.relative_to(root))} -> {diagnostic(value)}"
                )
    if broken:
        for item in sorted(set(broken)):
                report.fail(f"핵심 문서나 산출물에서 가리키는 경로가 없습니다: {item}")
    else:
        report.ok("핵심 문서와 선택 문서에서 가리키는 경로가 모두 있습니다")


def check_status_resurrection(
    root: Path, roles: dict[str, str], report: Report
) -> None:
    status = role_path(root, roles, "status")
    if not status.exists():
        report.warn("상태 문서가 없어 삭제 영역 검사를 건너뜁니다")
        return
    text = read_utf8(status, report, "상태 문서")
    if text is None:
        return
    match = re.search(
        r"(?:Deletion Zone|\u5220\u9664\u533a)(?P<body>.*?)(?:\n## |\Z)",
        text,
        re.DOTALL | re.IGNORECASE,
    )
    resurrected: list[str] = []
    if match:
        for value in CODE_PATH_RE.findall(match.group("body")):
            normalized = value.replace("\\", "/")
            if plausible_deletion_path(normalized):
                resolved = resolve_within_root(root, root, normalized)
                if resolved is not None and resolved.exists():
                    resurrected.append(value)
    if resurrected:
        for value in sorted(set(resurrected)):
            report.fail(f"삭제 영역에 지정한 항목이 다시 만들어졌습니다: {diagnostic(value)}")
    else:
        report.ok("삭제 영역에 지정한 항목이 다시 만들어지지 않았습니다")


def combined_history_events(
    active_path: Path, archive_path: Path, report: Report
) -> tuple[list[str], Counter[str]] | None:
    active_text = read_utf8(active_path, report, "현재 이력 문서")
    if active_text is None:
        return None
    archive_text = ""
    if archive_path.exists():
        loaded_archive = read_utf8(archive_path, report, "보관 이력 문서")
        if loaded_archive is None:
            return None
        archive_text = loaded_archive
    active_events = event_contents(active_text)
    return active_events, Counter(active_events + event_contents(archive_text))


def previous_history_events(root: Path, roles: dict[str, str]) -> Counter[str] | None:
    head = run_git(root, ["rev-parse", "--verify", "HEAD"])
    if head is None or head.returncode != 0:
        return None
    previous_events: Counter[str] = Counter()
    for relative in (roles["history"], roles["history_archive"]):
        command = run_git(root, ["show", f"HEAD:{relative}"])
        if command is None:
            return None
        if command.returncode == 0:
            previous_events.update(event_contents(command.stdout))
    return previous_events


def check_derived_history_index(root: Path, report: Report) -> None:
    tracked = run_git(
        root,
        ["ls-files", "--error-unmatch", ".governance/project-log.sqlite"],
    )
    if tracked is not None and tracked.returncode == 0:
        report.fail(
                ".governance/project-log.sqlite는 문서에서 다시 만들 수 있는 색인이므로 커밋하면 안 됩니다"
        )


def check_log(
    root: Path, roles: dict[str, str], report: Report, threshold: int
) -> None:
    active_path = role_path(root, roles, "history")
    archive_path = role_path(root, roles, "history_archive")
    if not active_path.exists():
        report.warn("이력 문서가 없어 기존 기록 보존 검사를 건너뜁니다")
        return
    events = combined_history_events(active_path, archive_path, report)
    if events is None:
        return
    active_events, current_events = events
    previous_events = previous_history_events(root, roles)
    if previous_events is None:
        report.warn(
            "Git 이력을 읽을 수 없어 HEAD 기준 기존 기록 비교와 추적 중인 파생 색인 검사를 건너뜁니다"
        )
    else:
        missing = previous_events - current_events
        if missing:
            report.warn(
                f"작업 폴더의 이력 {sum(missing.values())}건이 HEAD 기록과 다릅니다. 의도한 수정 또는 비식별화인지 확인하세요"
            )
        else:
            report.ok("현재 이력과 보관 이력을 합친 기록이 기존 항목을 유지합니다")
    if len(active_events) > threshold:
        report.warn(
            f"현재 이력에 항목이 {len(active_events)}건 있어 기준 {threshold}건을 넘었습니다. 보관 처리와 SQLite 색인 재생성 전에 검토하세요"
        )
    else:
        report.ok(
            f"현재 이력은 {len(active_events)}건으로 기준 {threshold}건 이내입니다"
        )
    if previous_events is not None:
        check_derived_history_index(root, report)


def parse_adr_status(text: str) -> str | None:
    patterns = (
        r"(?im)^(?:[-*]\s+)?(?:\*\*(?:status|\u72b6\u6001)\*\*|(?:status|\u72b6\u6001))\s*[:\uFF1A]\s*`?([a-z]+)`?(?:\s+by\s+ADR-\d{3,4})?\s*$",
        r"(?im)^##\s+(?:status|\u72b6\u6001)\s*\n+\s*`?([a-z]+)`?\s*$",
    )
    for pattern in patterns:
        match = re.search(pattern, text)
        if match:
            return match.group(1).lower()
    return None


def inline_adr_successor(text: str) -> str | None:
    match = ADR_INLINE_SUCCESSOR_RE.search(text)
    return match.group(1).upper() if match else None


def adr_identifier(text: str) -> str | None:
    match = re.search(r"(?im)^#\s+(ADR-\d{3,4})\b", text)
    return match.group(1).upper() if match else None


def indexed_adr_paths(
    root: Path, index: Path, index_text: str, report: Report
) -> set[Path]:
    indexed: set[Path] = set()
    for raw in markdown_link_targets(index_text):
        target = normalize_link_target(raw)
        resolved = resolve_target(root, index, target) if target is not None else None
        if (
            target is not None
            and target.endswith(".md")
            and (resolved is None or not resolved.exists())
        ):
            report.fail(
                "ADR 색인에서 가리키는 링크가 없습니다: "
                f"{diagnostic(index.relative_to(root))} -> {diagnostic(target)}"
            )
        if resolved is not None and resolved.suffix.lower() == ".md":
            indexed.add(resolved)
    return indexed


def collect_adr_sources(
    root: Path, adr_dir: Path, index: Path, report: Report
) -> dict[Path, str]:
    sources: dict[Path, str] = {}
    index_resolved = resolved_within_root(root, index)
    for path in sorted(adr_dir.glob("*.md")):
        resolved = resolved_within_root(root, path)
        if resolved is None:
            report.fail(
                "ADR 원본 경로가 프로젝트 최상위 폴더 밖으로 해석됩니다: "
                f"{diagnostic(path.relative_to(root))}"
            )
            continue
        if not resolved.is_file():
            report.fail(
                f"ADR 원본이 일반 파일이 아닙니다: {diagnostic(path.relative_to(root))}"
            )
            continue
        text = read_utf8(resolved, report, "ADR 원본")
        if text is None:
            continue
        if resolved == index_resolved or path.name.lower() == "template.md":
            continue
        sources[resolved] = text
    return sources


def report_unindexed_adrs(
    root: Path, sources: dict[Path, str], indexed_paths: set[Path], report: Report
) -> list[Path]:
    missing = [path for path in sources if path not in indexed_paths]
    for path in missing:
        report.fail(
            "ADR이 기준 색인에 없습니다: "
            f"{diagnostic(path.relative_to(root))}"
        )
    return missing


def check_adr_lifecycle(
    root: Path, adr_dir: Path, sources: dict[Path, str], report: Report
) -> bool:
    allowed = {"proposed", "accepted", "deprecated", "superseded"}
    statuses_supported = True
    for path, text in sources.items():
        status = parse_adr_status(text)
        if status is None:
            statuses_supported = False
            report.fail(
                f"ADR 상태를 판독할 수 없습니다: {diagnostic(path.relative_to(root))}"
            )
        elif status not in allowed:
            statuses_supported = False
            report.fail(
                "지원하지 않는 ADR 상태입니다: "
                f"{diagnostic(path.relative_to(root))} -> {status}"
            )
        successor = inline_adr_successor(text)
        if status == "superseded" and successor is None:
            report.fail(
                "대체된 ADR에 새 ADR을 가리키는 상태 표기가 없습니다: "
                f"{diagnostic(path.relative_to(root))}"
            )
        elif successor and successor not in {
            identifier
            for source_text in sources.values()
            if (identifier := adr_identifier(source_text)) is not None
        }:
            report.fail(
                "상태에서 가리키는 후속 ADR이 없습니다: "
                f"{diagnostic(path.relative_to(root))} -> {successor}"
            )
        supersedes = re.search(
            r"(?ims)^##\s+Supersedes\s*\n(?P<body>.*?)(?:\n## |\Z)", text
        )
        if supersedes and supersedes.group("body").strip().lower() not in {
            "none",
            "\u65e0",
        }:
            targets = ADR_TARGET_RE.findall(supersedes.group("body"))
            if not targets:
                report.warn(
                    "ADR의 Supersedes 대상을 자동으로 판독할 수 없습니다: "
                    f"{diagnostic(path.relative_to(root))}"
                )
            for target in targets:
                resolved = resolved_within_root(root, adr_dir / target)
                if resolved is None or not resolved.is_file():
                    report.fail(
                        "대체 대상으로 지정한 ADR이 없습니다: "
                        f"{diagnostic(path.relative_to(root))} -> {target}"
                    )
    return statuses_supported


def check_adr(root: Path, roles: dict[str, str], report: Report) -> None:
    adr_dir = role_path(root, roles, "adr_dir")
    if not adr_dir.exists():
        report.warn("ADR 폴더가 없습니다. 실제로 중요한 결정을 기록할 때 필요에 따라 만드세요")
        return
    index = role_path(root, roles, "adr_index")
    if not index.exists():
        report.fail("ADR 폴더는 있지만 기준 색인 README.md가 없습니다")
        return
    index_text = read_utf8(index, report, "ADR 색인")
    if index_text is None:
        return
    indexed_paths = indexed_adr_paths(root, index, index_text, report)
    sources = collect_adr_sources(root, adr_dir, index, report)
    missing = report_unindexed_adrs(root, sources, indexed_paths, report)
    custom_layout = (
        roles["adr_dir"] != DEFAULT_ROLES["adr_dir"]
        or roles["adr_index"] != DEFAULT_ROLES["adr_index"]
    )
    if custom_layout:
        if not missing:
            report.ok(
                f"사용자 지정 ADR 색인이 Markdown 결정 문서 {len(sources)}개를 모두 포함합니다"
            )
        report.warn(
            "사용자 지정 ADR 파일명과 수명 주기는 사람이 검토해야 합니다. 자동 검사는 색인과 링크 무결성만 확인합니다"
        )
        return
    if check_adr_lifecycle(root, adr_dir, sources, report) and not missing:
        report.ok(f"ADR 색인이 결정 문서 {len(sources)}개를 모두 포함합니다")


def check_test_ids(
    root: Path, roles: dict[str, str], files: list[Path], report: Report
) -> None:
    tests_file = role_path(root, roles, "tests")
    refs: set[str] = set()
    for path in files:
        parts = path.relative_to(root).parts
        if path == tests_file or any(
            section in parts
            for section in ("templates", "skills", "commands", "agents", "references")
        ):
            continue
        refs.update(
            value.upper()
            for value in TEST_ID_RE.findall(path.read_text(encoding="utf-8"))
        )
    refs.discard("TEST-ID")
    if not refs:
        report.ok("문서 사이에서 TEST-ID 참조를 찾지 못했습니다")
        return
    if not tests_file.exists():
        report.warn(
            f"TEST-ID 참조가 {len(refs)}개 있지만 연결된 테스트 목록이 없습니다. 예시인지 확인하세요"
        )
        return
    tests_text = read_utf8(tests_file, report, "테스트 목록")
    if tests_text is None:
        return
    defined = {value.upper() for value in TEST_ID_RE.findall(tests_text)}
    missing = refs - defined
    if missing:
        report.fail(
            "테스트 목록에 없는 TEST-ID입니다: " + ", ".join(sorted(missing))
        )
    else:
        report.ok("문서 사이의 모든 TEST-ID가 테스트 목록에 있습니다")


def check_orphans(root: Path, files: list[Path], report: Report) -> None:
    candidates = [
        path
        for path in files
        if "docs" in path.relative_to(root).parts
        and "templates" not in path.relative_to(root).parts
        and path.name != "README.md"
    ]
    all_text = {path: path.read_text(encoding="utf-8") for path in files}
    orphans: list[str] = []
    for candidate in candidates:
        relative = candidate.relative_to(root).as_posix()
        if not any(
            path != candidate and (relative in text or candidate.name in text)
            for path, text in all_text.items()
        ):
            orphans.append(diagnostic(relative))
    if orphans:
        report.warn(
            "다른 문서에서 연결하지 않는 문서가 있을 수 있습니다. 링크를 추가하거나 보관할지 검토하세요: "
            + ", ".join(orphans)
        )
    else:
        report.ok("docs/ 아래에서 연결되지 않은 것으로 보이는 문서를 찾지 못했습니다")


def check_spine(
    root: Path, roles: dict[str, str], report: Report, threshold: int
) -> None:
    report.section("spine")
    for role in ("constitution", "map", "status", "history", "agents"):
        name = roles[role]
        if role_path(root, roles, role).exists():
            report.ok(f"{diagnostic(name)} 문서가 있습니다 ({role})")
        else:
            report.warn(
                f"{diagnostic(name)} 문서가 없습니다 ({role}). 단계적으로 도입하는 중이라면 정상일 수 있습니다"
            )
    check_spine_paths(root, roles, report)
    check_status_resurrection(root, roles, report)
    check_log(root, roles, report, threshold)


def check_context(root: Path, roles: dict[str, str], report: Report) -> None:
    report.section("context")
    context = role_path(root, roles, "context")
    if not context.exists():
        report.warn(
            "맥락 문서가 없습니다. 오래 유지할 도메인 언어가 없다면 빈 문서를 만들지 마세요"
        )
        return
    report.ok(
        "맥락 문서가 있습니다. 용어의 경계와 코드 일치 여부는 사람이 검토해야 합니다"
    )


def check_artifacts(root: Path, roles: dict[str, str], report: Report) -> None:
    report.section("artifacts")
    for role in ("contract", "tests", "regression"):
        if not role_path(root, roles, role).exists():
            report.warn(
                f"{diagnostic(roles[role])} 문서가 없습니다 ({role}). 단계적으로 도입하는 중이라면 정상일 수 있습니다"
            )
    files = markdown_files(root, report)
    check_markdown_links(root, files, report)
    check_test_ids(root, roles, files, report)
    check_orphans(root, files, report)


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, add_help=False, formatter_class=KoreanHelpFormatter
    )
    parser._positionals.title = "위치 인수"
    parser._optionals.title = "옵션"
    parser.add_argument(
        "-h", "--help", action="help", help="도움말을 표시하고 종료합니다"
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path.cwd(),
        help="검사할 저장소 최상위 폴더 (기본값: 현재 폴더)",
    )
    parser.add_argument(
        "--scope",
        choices=("spine", "context", "adr", "artifacts", "full"),
        default="full",
        help="검사 범위 (기본값: full)",
    )
    parser.add_argument(
        "--log-threshold",
        type=int,
        default=200,
        help="현재 이력을 보관할지 검토할 항목 수 기준 (기본값: 200)",
    )
    args = parser.parse_args()

    root = args.root.resolve()
    if not root.is_dir():
        print(f"폴더가 아닙니다: {diagnostic(root)}", file=sys.stderr)
        return 2
    report = Report()
    roles = load_roles(root, report)
    if args.scope in ("spine", "full"):
        check_spine(root, roles, report, args.log_threshold)
    if args.scope in ("context", "full"):
        check_context(root, roles, report)
    if args.scope in ("adr", "full"):
        report.section("adr")
        check_adr(root, roles, report)
    if args.scope in ("artifacts", "full"):
        check_artifacts(root, roles, report)

    print()
    if report.failures:
        print(
            f"✗ 자동 검사에서 문제 {report.failures}건을 찾았습니다. 의미 검토에 앞서 무결성 오류를 수정하세요."
        )
        return 1
    print(
        "✓ 자동 검사를 통과했습니다. 경고를 직접 검토한 뒤 의미 검토를 진행하세요."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
