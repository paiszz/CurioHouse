"""Deterministic visual asset resolver and selective workspace stager for Ekko.

Reads `assets/manifest.json` (schemaVersion: 1), maps free-form Rohan storyboard scenes
by `channel_slug` (primary key) with alias normalization and traceable deterministic
fallbacks, enforces strict path-containment security, and stages ONLY needed assets
into `<work_dir>/assets/`.
"""

from __future__ import annotations

import json
import re
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Sequence
from urllib.parse import unquote

from worker.src.ekko.contracts import StoryboardScene
from worker.src.errors import PermanentJobError
from worker.src.temp_storage import ALLOWED_CHANNELS

MANIFEST_SCHEMA_VERSION = 1
ALLOWED_ASSET_FORMATS = frozenset({"svg", "png"})
_TOKEN_SPLIT_RE = re.compile(r"[^a-z0-9]+")


@dataclass(frozen=True)
class AssetFileSpec:
    """Validated visual asset entry from `assets/manifest.json`."""

    asset_id: str
    relative_path: str
    absolute_path: Path
    format: str
    width: int
    height: int
    aliases: tuple[str, ...]
    has_alpha: bool = False
    kind: str = ""


@dataclass(frozen=True)
class CharacterManifestEntry:
    """Validated character definition inside a channel manifest."""

    character_id: str
    name: str
    role: str
    aliases: tuple[str, ...]
    default_variant: str
    variant_kind: str
    variants: dict[str, AssetFileSpec]
    accessories: dict[str, AssetFileSpec]


@dataclass(frozen=True)
class ChannelManifestEntry:
    """Validated channel definition keyed by `channel_slug`."""

    channel_slug: str
    style_type: str
    default_character: str
    characters: dict[str, CharacterManifestEntry]
    elements: dict[str, AssetFileSpec]


@dataclass(frozen=True)
class AssetManifest:
    """Validated root manifest loaded from `<assets_dir>/manifest.json`."""

    schema_version: int
    assets_root: Path
    channels: dict[str, ChannelManifestEntry]


@dataclass(frozen=True)
class ResolvedActorAsset:
    """Deterministic asset resolution result for a single actor in `visibleActors`."""

    actor_id: str
    character_id: str
    character_name: str
    variant_id: str
    character_asset: AssetFileSpec
    accessory_id: str | None = None
    accessory_asset: AssetFileSpec | None = None
    used_variant_fallback: bool = False
    fallback_reasons: tuple[str, ...] = ()


@dataclass(frozen=True)
class ResolvedSceneAssets:
    """Deterministic asset resolution result for a single `StoryboardScene`."""

    scene_index: int
    channel_slug: str
    character_id: str | None
    character_name: str | None
    variant_id: str | None
    character_asset: AssetFileSpec | None
    accessory_id: str | None = None
    accessory_asset: AssetFileSpec | None = None
    used_character_fallback: bool = False
    used_variant_fallback: bool = False
    fallback_reasons: tuple[str, ...] = ()
    visible_actor_assets: tuple[ResolvedActorAsset, ...] | None = None


@dataclass(frozen=True)
class StagedAssetsResult:
    """Result of selective staging into `<work_dir>/assets/`."""

    work_dir: Path
    staging_root: Path
    staged_files: dict[str, Path]
    scene_resolutions: tuple[ResolvedSceneAssets, ...]
    element_assets: tuple[AssetFileSpec, ...]


def normalize_lookup_token(raw: str | None) -> str:
    """Normalizes free-form Indonesian/English storyboard labels for alias matching."""
    if not isinstance(raw, str):
        return ""
    lowered = raw.strip().lower()
    if not lowered:
        return ""
    tokens = [t for t in _TOKEN_SPLIT_RE.split(lowered) if t]
    return " ".join(tokens)


def _require_non_empty_str(value: Any, field_name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise PermanentJobError(f"Manifest field '{field_name}' must be a non-empty string.")
    return value.strip()


def _require_positive_int(value: Any, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise PermanentJobError(
            f"Manifest field '{field_name}' must be a positive integer."
        )
    return value


def _parse_aliases(raw: Any, field_name: str) -> tuple[str, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise PermanentJobError(f"Manifest field '{field_name}' must be a list of strings.")
    result: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str) or not item.strip():
            raise PermanentJobError(
                f"Manifest field '{field_name}' contains an invalid alias."
            )
        norm = normalize_lookup_token(item)
        if norm and norm not in seen:
            seen.add(norm)
            result.append(norm)
    return tuple(result)


def _validate_relative_asset_path(raw_path: Any, field_name: str) -> str:
    """Strictly validates a manifest relative path (blocks URLs, absolute, traversal, control chars)."""
    rel = _require_non_empty_str(raw_path, field_name)
    lower = rel.lower()
    if lower.startswith(("http://", "https://", "file://", "storage://", "data:")):
        raise PermanentJobError(
            f"Manifest path '{field_name}' must be relative, not a URL."
        )

    decoded_once = unquote(rel)
    decoded_twice = unquote(decoded_once)
    for candidate in (rel, decoded_once, decoded_twice):
        if (
            "\\" in candidate
            or ".." in candidate
            or "?" in candidate
            or "#" in candidate
            or any(ord(ch) < 32 or ord(ch) == 127 for ch in candidate)
        ):
            raise PermanentJobError(
                f"Manifest path '{field_name}' contains forbidden traversal or control characters."
            )
    if "%" in rel:
        raise PermanentJobError(
            f"Manifest path '{field_name}' must not contain percent-encoded characters."
        )
    if rel.startswith("/") or rel.endswith("/"):
        raise PermanentJobError(
            f"Manifest path '{field_name}' must not start or end with '/'."
        )
    if re.match(r"^[A-Za-z]:", rel):
        raise PermanentJobError(
            f"Manifest path '{field_name}' must not be a drive-qualified absolute path."
        )
    path_obj = Path(rel)
    if path_obj.is_absolute():
        raise PermanentJobError(
            f"Manifest path '{field_name}' must be relative to assets_dir."
        )
    segments = rel.split("/")
    if any(not seg or seg in (".", "..") for seg in segments):
        raise PermanentJobError(
            f"Manifest path '{field_name}' contains invalid path segments."
        )
    return rel


def _assert_no_symlink_escape(target: Path, root: Path, label: str) -> Path:
    """Verifies `target` and all parent components inside `root` do not escape via symlinks."""
    resolved_root = root.resolve()
    if target.is_symlink():
        raise PermanentJobError(f"Symlink rejected for {label}: {target.name}")

    # Check intermediate parents between target and root for symlinks
    cur = target
    while True:
        if cur.is_symlink():
            raise PermanentJobError(f"Symlink component rejected for {label}.")
        if cur == root or cur.parent == cur:
            break
        cur = cur.parent

    resolved_target = target.resolve()
    try:
        resolved_target.relative_to(resolved_root)
    except ValueError as exc:
        raise PermanentJobError(
            f"Path traversal blocked for {label}: escapes allowed root."
        ) from exc
    return resolved_target


def _resolve_and_validate_asset_file(
    assets_root: Path,
    raw_rel_path: Any,
    field_name: str,
) -> tuple[str, Path]:
    rel = _validate_relative_asset_path(raw_rel_path, field_name)
    candidate = assets_root / Path(*rel.split("/"))
    resolved = _assert_no_symlink_escape(candidate, assets_root, field_name)
    if not resolved.exists():
        raise PermanentJobError(f"Asset file not found: {rel}")
    if not resolved.is_file():
        raise PermanentJobError(f"Asset path is not a regular file (directory?): {rel}")
    if resolved.stat().st_size <= 0:
        raise PermanentJobError(f"Asset file is empty (0 bytes): {rel}")
    return rel, resolved


def _assert_no_alias_conflicts(
    namespace: str,
    candidates: Mapping[str, tuple[str, ...]],
) -> None:
    """Rejects manifests where two candidates in the same namespace claim the same alias."""
    owners: dict[str, str] = {}
    for cid in sorted(candidates.keys()):
        keys = set((normalize_lookup_token(cid),) + candidates[cid])
        for key in keys:
            if not key:
                continue
            existing = owners.get(key)
            if existing is not None and existing != cid:
                raise PermanentJobError(
                    f"Conflicting alias '{key}' in {namespace}: claimed by both '{existing}' and '{cid}'."
                )
            owners[key] = cid


def _parse_asset_spec(
    *,
    asset_id: str,
    raw: Any,
    assets_root: Path,
    field_prefix: str,
    seen_paths: set[str],
) -> AssetFileSpec:
    if not isinstance(raw, Mapping):
        raise PermanentJobError(f"Manifest entry '{field_prefix}' must be an object.")
    rel, abs_path = _resolve_and_validate_asset_file(
        assets_root, raw.get("path"), f"{field_prefix}.path"
    )
    rel_key = rel.casefold()
    if rel_key in seen_paths:
        raise PermanentJobError(f"Duplicate or case-colliding asset path in manifest: {rel}")
    seen_paths.add(rel_key)

    fmt = _require_non_empty_str(raw.get("format"), f"{field_prefix}.format").lower()
    if fmt not in ALLOWED_ASSET_FORMATS:
        raise PermanentJobError(
            f"Unsupported asset format '{fmt}' in '{field_prefix}.format'."
        )
    width = _require_positive_int(raw.get("width"), f"{field_prefix}.width")
    height = _require_positive_int(raw.get("height"), f"{field_prefix}.height")
    aliases = _parse_aliases(raw.get("aliases"), f"{field_prefix}.aliases")

    raw_has_alpha = raw.get("hasAlpha", False)
    if not isinstance(raw_has_alpha, bool):
        raise PermanentJobError(
            f"Manifest field '{field_prefix}.hasAlpha' must be a boolean."
        )
    has_alpha = raw_has_alpha
    kind = str(raw.get("kind") or "").strip()

    return AssetFileSpec(
        asset_id=asset_id,
        relative_path=rel,
        absolute_path=abs_path,
        format=fmt,
        width=width,
        height=height,
        aliases=aliases,
        has_alpha=has_alpha,
        kind=kind,
    )


def load_asset_manifest(assets_dir: Path) -> AssetManifest:
    """Loads and strictly validates `<assets_dir>/manifest.json` and all referenced files."""
    if not assets_dir.exists() or not assets_dir.is_dir():
        raise PermanentJobError(f"Assets directory not found: {assets_dir}")
    resolved_root = assets_dir.resolve()
    manifest_file = resolved_root / "manifest.json"
    resolved_manifest = _assert_no_symlink_escape(
        manifest_file, resolved_root, "manifest.json"
    )
    if not resolved_manifest.is_file():
        raise PermanentJobError(f"Assets manifest not found: {manifest_file}")

    try:
        raw_doc = json.loads(resolved_manifest.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PermanentJobError("assets/manifest.json is unreadable or invalid JSON.") from exc

    if not isinstance(raw_doc, Mapping):
        raise PermanentJobError("assets/manifest.json must be a JSON object.")

    schema_version = raw_doc.get("schemaVersion")
    if isinstance(schema_version, bool) or schema_version != MANIFEST_SCHEMA_VERSION:
        raise PermanentJobError(
            f"Unsupported assets/manifest.json schemaVersion: {schema_version!r}"
        )

    raw_channels = raw_doc.get("channels")
    if not isinstance(raw_channels, Mapping) or not raw_channels:
        raise PermanentJobError("assets/manifest.json must define non-empty 'channels'.")

    seen_paths: set[str] = set()
    channels: dict[str, ChannelManifestEntry] = {}

    for raw_ch_slug, raw_ch in raw_channels.items():
        ch_slug = _require_non_empty_str(raw_ch_slug, "channel_slug").casefold()
        if ch_slug in channels:
            raise PermanentJobError(
                f"Duplicate case-folded channel ID in manifest: '{ch_slug}'."
            )
        if ch_slug not in ALLOWED_CHANNELS:
            raise PermanentJobError(f"Unsupported channel in manifest: '{ch_slug}'.")
        if not isinstance(raw_ch, Mapping):
            raise PermanentJobError(f"Channel '{ch_slug}' manifest entry must be an object.")

        style_type = str(raw_ch.get("styleType") or "").strip()
        default_char = _require_non_empty_str(
            raw_ch.get("defaultCharacter"), f"channels.{ch_slug}.defaultCharacter"
        ).casefold()

        raw_chars = raw_ch.get("characters")
        if not isinstance(raw_chars, Mapping) or not raw_chars:
            raise PermanentJobError(
                f"Channel '{ch_slug}' must define non-empty 'characters'."
            )

        parsed_chars: dict[str, CharacterManifestEntry] = {}
        for raw_char_id, raw_char in raw_chars.items():
            char_id = _require_non_empty_str(
                raw_char_id, f"channels.{ch_slug}.characters.<id>"
            ).casefold()
            if char_id in parsed_chars:
                raise PermanentJobError(
                    f"Duplicate case-folded character ID '{char_id}' in channel '{ch_slug}'."
                )
            if not isinstance(raw_char, Mapping):
                raise PermanentJobError(
                    f"Character '{char_id}' in '{ch_slug}' must be an object."
                )
            char_name = _require_non_empty_str(
                raw_char.get("name"), f"channels.{ch_slug}.characters.{char_id}.name"
            )
            char_role = str(raw_char.get("role") or "").strip()
            char_aliases = _parse_aliases(
                raw_char.get("aliases"), f"channels.{ch_slug}.characters.{char_id}.aliases"
            )
            default_variant = _require_non_empty_str(
                raw_char.get("defaultVariant"),
                f"channels.{ch_slug}.characters.{char_id}.defaultVariant",
            ).casefold()
            variant_kind = _require_non_empty_str(
                raw_char.get("variantKind"),
                f"channels.{ch_slug}.characters.{char_id}.variantKind",
            )

            raw_variants = raw_char.get("variants")
            if not isinstance(raw_variants, Mapping) or not raw_variants:
                raise PermanentJobError(
                    f"Character '{char_id}' in '{ch_slug}' must define non-empty 'variants'."
                )
            parsed_variants: dict[str, AssetFileSpec] = {}
            for raw_var_id, raw_var in raw_variants.items():
                var_id = _require_non_empty_str(
                    raw_var_id, f"channels.{ch_slug}.characters.{char_id}.variants.<id>"
                ).casefold()
                if var_id in parsed_variants:
                    raise PermanentJobError(
                        f"Duplicate case-folded variant ID '{var_id}' for character '{char_id}'."
                    )
                parsed_variants[var_id] = _parse_asset_spec(
                    asset_id=var_id,
                    raw=raw_var,
                    assets_root=resolved_root,
                    field_prefix=f"channels.{ch_slug}.characters.{char_id}.variants.{var_id}",
                    seen_paths=seen_paths,
                )

            _assert_no_alias_conflicts(
                f"channels.{ch_slug}.characters.{char_id}.variants",
                {vid: spec.aliases for vid, spec in parsed_variants.items()},
            )

            if default_variant not in parsed_variants:
                raise PermanentJobError(
                    f"Character '{char_id}' defaultVariant '{default_variant}' not found in variants."
                )

            parsed_accessories: dict[str, AssetFileSpec] = {}
            raw_accs = raw_char.get("accessories")
            if raw_accs is not None:
                if not isinstance(raw_accs, Mapping):
                    raise PermanentJobError(
                        f"Character '{char_id}' accessories must be an object."
                    )
                for raw_acc_id, raw_acc in raw_accs.items():
                    acc_id = _require_non_empty_str(
                        raw_acc_id,
                        f"channels.{ch_slug}.characters.{char_id}.accessories.<id>",
                    ).casefold()
                    if acc_id in parsed_accessories:
                        raise PermanentJobError(
                            f"Duplicate case-folded accessory ID '{acc_id}' for character '{char_id}'."
                        )
                    parsed_accessories[acc_id] = _parse_asset_spec(
                        asset_id=acc_id,
                        raw=raw_acc,
                        assets_root=resolved_root,
                        field_prefix=f"channels.{ch_slug}.characters.{char_id}.accessories.{acc_id}",
                        seen_paths=seen_paths,
                    )

                _assert_no_alias_conflicts(
                    f"channels.{ch_slug}.characters.{char_id}.accessories",
                    {aid: spec.aliases for aid, spec in parsed_accessories.items()},
                )

            parsed_chars[char_id] = CharacterManifestEntry(
                character_id=char_id,
                name=char_name,
                role=char_role,
                aliases=char_aliases,
                default_variant=default_variant,
                variant_kind=variant_kind,
                variants=parsed_variants,
                accessories=parsed_accessories,
            )

        _assert_no_alias_conflicts(
            f"channels.{ch_slug}.characters",
            {
                cid: tuple(
                    dict.fromkeys((normalize_lookup_token(entry.name),) + entry.aliases)
                )
                for cid, entry in parsed_chars.items()
            },
        )

        if default_char not in parsed_chars:
            raise PermanentJobError(
                f"Channel '{ch_slug}' defaultCharacter '{default_char}' not found in characters."
            )

        parsed_elements: dict[str, AssetFileSpec] = {}
        raw_elements = raw_ch.get("elements")
        if raw_elements is not None:
            if not isinstance(raw_elements, Mapping):
                raise PermanentJobError(f"Channel '{ch_slug}' elements must be an object.")
            for raw_el_id, raw_el in raw_elements.items():
                el_id = _require_non_empty_str(
                    raw_el_id, f"channels.{ch_slug}.elements.<id>"
                ).casefold()
                if el_id in parsed_elements:
                    raise PermanentJobError(
                        f"Duplicate case-folded element ID '{el_id}' in channel '{ch_slug}'."
                    )
                parsed_elements[el_id] = _parse_asset_spec(
                    asset_id=el_id,
                    raw=raw_el,
                    assets_root=resolved_root,
                    field_prefix=f"channels.{ch_slug}.elements.{el_id}",
                    seen_paths=seen_paths,
                )

            _assert_no_alias_conflicts(
                f"channels.{ch_slug}.elements",
                {eid: spec.aliases for eid, spec in parsed_elements.items()},
            )

        channels[ch_slug] = ChannelManifestEntry(
            channel_slug=ch_slug,
            style_type=style_type,
            default_character=default_char,
            characters=parsed_chars,
            elements=parsed_elements,
        )

    return AssetManifest(
        schema_version=MANIFEST_SCHEMA_VERSION,
        assets_root=resolved_root,
        channels=channels,
    )


def _match_by_id_or_alias(
    query: str,
    candidates: Mapping[str, tuple[str, ...]],
) -> str | None:
    """Deterministically matches `query` against candidate IDs and aliases.

    Priority:
    1. Exact normalized match on candidate ID or any alias.
    2. Longest word-boundary match where an alias/ID appears inside `query`.
    """
    norm_query = normalize_lookup_token(query)
    if not norm_query:
        return None

    # Pass 1: exact normalized match (sorted by candidate ID for order independence)
    for cid in sorted(candidates.keys()):
        aliases = candidates[cid]
        if norm_query == normalize_lookup_token(cid):
            return cid
        for alias in aliases:
            if norm_query == alias:
                return cid

    # Pass 2: deterministic longest word-boundary substring match
    padded_query = f" {norm_query} "
    best_match: tuple[int, str] | None = None
    for cid in sorted(candidates.keys()):
        aliases = candidates[cid]
        all_keys = (normalize_lookup_token(cid),) + aliases
        for key in all_keys:
            if not key:
                continue
            if f" {key} " in padded_query:
                score = len(key)
                if best_match is None or score > best_match[0] or (
                    score == best_match[0] and cid < best_match[1]
                ):
                    best_match = (score, cid)
    return best_match[1] if best_match is not None else None


class AssetResolver:
    """Manifest-backed deterministic resolver & selective stager for Ekko visual assets."""

    def __init__(self, manifest: AssetManifest) -> None:
        self._manifest = manifest

    @classmethod
    def from_assets_dir(cls, assets_dir: Path) -> "AssetResolver":
        return cls(load_asset_manifest(assets_dir))

    @property
    def manifest(self) -> AssetManifest:
        return self._manifest

    def _get_channel(self, channel_slug: str) -> ChannelManifestEntry:
        clean = str(channel_slug or "").strip().lower()
        if clean not in self._manifest.channels:
            raise PermanentJobError(
                f"Channel '{clean}' is not defined in assets/manifest.json."
            )
        return self._manifest.channels[clean]

    def resolve_element(
        self,
        channel_slug: str,
        element_query: str,
    ) -> AssetFileSpec | None:
        """Resolves a channel element (e.g. LunaVault collage/texture/stamp) by ID or alias."""
        ch = self._get_channel(channel_slug)
        if not ch.elements:
            return None
        candidate_map = {el_id: spec.aliases for el_id, spec in ch.elements.items()}
        matched = _match_by_id_or_alias(element_query, candidate_map)
        return ch.elements[matched] if matched is not None else None

    def list_channel_elements(self, channel_slug: str) -> tuple[AssetFileSpec, ...]:
        """Returns all validated static elements registered for `channel_slug`."""
        ch = self._get_channel(channel_slug)
        return tuple(ch.elements[k] for k in sorted(ch.elements.keys()))

    def _resolve_character_variant_and_accessory(
        self,
        char_entry: CharacterManifestEntry,
        scene: StoryboardScene,
        *,
        is_primary_expression_target: bool,
    ) -> tuple[str, AssetFileSpec, str | None, AssetFileSpec | None, bool, tuple[str, ...]]:
        """Resolves optional accessory and expression/pose variant for a validated character."""
        fallback_reasons: list[str] = []

        # 1. Resolve optional accessory in strict priority order:
        #    (1) scene.character -> (2) scene.expression_or_pose -> (3) scene.location
        accessory_id: str | None = None
        accessory_asset: AssetFileSpec | None = None
        if char_entry.accessories:
            acc_candidates = {
                aid: spec.aliases for aid, spec in char_entry.accessories.items()
            }
            matched_acc_id: str | None = None
            for field_text in (
                scene.character,
                scene.expression_or_pose,
                scene.location,
            ):
                matched_acc_id = _match_by_id_or_alias(field_text, acc_candidates)
                if matched_acc_id is not None:
                    break
            if matched_acc_id is not None:
                accessory_id = matched_acc_id
                accessory_asset = char_entry.accessories[matched_acc_id]

        # 2. Resolve expression / pose variant
        var_candidates = {
            vid: spec.aliases for vid, spec in char_entry.variants.items()
        }
        matched_var_id = _match_by_id_or_alias(scene.expression_or_pose, var_candidates)
        used_var_fallback = False
        if matched_var_id is None:
            matched_var_id = char_entry.default_variant
            # Only flag unexpected variant fallback when this actor is the primary expression target
            # and not an NPC base whose expression_or_pose named an accessory role.
            if is_primary_expression_target and not (
                char_entry.variant_kind == "npc_base" and accessory_id is not None
            ):
                used_var_fallback = True
                fallback_reasons.append(
                    f"unknown_variant:{scene.expression_or_pose.strip()}"
                )

        char_asset = char_entry.variants[matched_var_id]
        return (
            matched_var_id,
            char_asset,
            accessory_id,
            accessory_asset,
            used_var_fallback,
            tuple(fallback_reasons),
        )

    def _assert_asset_spec_available(
        self,
        spec: AssetFileSpec,
        *,
        scene_index: int,
        actor_id: str,
    ) -> None:
        src = _assert_no_symlink_escape(
            spec.absolute_path,
            self._manifest.assets_root,
            f"scene[{scene_index}].actor:{actor_id}:{spec.relative_path}",
        )
        if not src.exists() or not src.is_file() or src.stat().st_size <= 0:
            raise PermanentJobError(
                f"Scene {scene_index}: missing or empty asset file for visible actor "
                f"'{actor_id}': {spec.relative_path}"
            )

    def resolve_scene(
        self,
        channel_slug: str,
        scene: StoryboardScene,
    ) -> ResolvedSceneAssets:
        """Maps a `StoryboardScene` to character, variant, and optional NPC accessory assets.

        Multi-character rules (Distriklol):
        - When `scene.visible_actors` is provided (`tuple[str, ...]`), resolves EVERY actor
          in exact order with ZERO silent fallback to Kiko; raises `PermanentJobError` if
          any requested actor is unknown or its asset file is missing.
        - When `scene.visible_actors == ()` (`visibleActors: []`), resolves ZERO actors
          without falling back to `scene.character` or Kiko.
        - When `scene.visible_actors is None` (legacy / LunaVault), preserves exact
          legacy single-character resolution via `scene.character`.
        """
        ch = self._get_channel(channel_slug)

        # Multi-character Distriklol path when `visibleActors` is explicitly provided
        if ch.channel_slug == "distriklol" and scene.visible_actors is not None:
            if len(scene.visible_actors) == 0:
                return ResolvedSceneAssets(
                    scene_index=scene.index,
                    channel_slug=ch.channel_slug,
                    character_id=None,
                    character_name=None,
                    variant_id=None,
                    character_asset=None,
                    accessory_id=None,
                    accessory_asset=None,
                    used_character_fallback=False,
                    used_variant_fallback=False,
                    fallback_reasons=(),
                    visible_actor_assets=(),
                )

            char_candidates = {
                cid: tuple(
                    dict.fromkeys(
                        (normalize_lookup_token(entry.name),) + entry.aliases
                    )
                )
                for cid, entry in ch.characters.items()
            }
            scene_primary_char_id = _match_by_id_or_alias(scene.character, char_candidates)

            resolved_actors: list[ResolvedActorAsset] = []
            for actor_id in scene.visible_actors:
                clean_actor_id = (
                    actor_id.strip().lower() if isinstance(actor_id, str) else ""
                )
                char_entry = ch.characters.get(clean_actor_id)
                if char_entry is None:
                    raise PermanentJobError(
                        f"Scene {scene.index}: visible actor '{actor_id}' is not registered "
                        f"in channel '{ch.channel_slug}' asset manifest."
                    )

                (
                    var_id,
                    char_asset,
                    acc_id,
                    acc_asset,
                    used_var_fb,
                    var_fb_reasons,
                ) = self._resolve_character_variant_and_accessory(
                    char_entry,
                    scene,
                    is_primary_expression_target=(clean_actor_id == scene_primary_char_id),
                )
                self._assert_asset_spec_available(
                    char_asset, scene_index=scene.index, actor_id=clean_actor_id
                )
                if acc_asset is not None:
                    self._assert_asset_spec_available(
                        acc_asset, scene_index=scene.index, actor_id=clean_actor_id
                    )

                resolved_actors.append(
                    ResolvedActorAsset(
                        actor_id=clean_actor_id,
                        character_id=char_entry.character_id,
                        character_name=char_entry.name,
                        variant_id=var_id,
                        character_asset=char_asset,
                        accessory_id=acc_id,
                        accessory_asset=acc_asset,
                        used_variant_fallback=used_var_fb,
                        fallback_reasons=var_fb_reasons,
                    )
                )

            # Primary legacy slot mirrors the scene's primary character if present in visibleActors,
            # otherwise the first requested visible actor (never introduces an unrequested character).
            primary = next(
                (a for a in resolved_actors if a.actor_id == scene_primary_char_id),
                resolved_actors[0],
            )
            return ResolvedSceneAssets(
                scene_index=scene.index,
                channel_slug=ch.channel_slug,
                character_id=primary.character_id,
                character_name=primary.character_name,
                variant_id=primary.variant_id,
                character_asset=primary.character_asset,
                accessory_id=primary.accessory_id,
                accessory_asset=primary.accessory_asset,
                used_character_fallback=False,
                used_variant_fallback=primary.used_variant_fallback,
                fallback_reasons=primary.fallback_reasons,
                visible_actor_assets=tuple(resolved_actors),
            )

        # Legacy single-character resolution (`visibleActors` absent or non-Distriklol channel)
        fallback_reasons: list[str] = []

        # 1. Resolve character by channel_slug
        char_candidates = {
            cid: tuple(
                dict.fromkeys(
                    (normalize_lookup_token(entry.name),) + entry.aliases
                )
            )
            for cid, entry in ch.characters.items()
        }
        matched_char_id = _match_by_id_or_alias(scene.character, char_candidates)
        used_char_fallback = False
        if matched_char_id is None:
            matched_char_id = ch.default_character
            used_char_fallback = True
            fallback_reasons.append(f"unknown_character:{scene.character.strip()}")

        char_entry = ch.characters[matched_char_id]
        (
            matched_var_id,
            char_asset,
            accessory_id,
            accessory_asset,
            used_var_fallback,
            var_fb_reasons,
        ) = self._resolve_character_variant_and_accessory(
            char_entry,
            scene,
            is_primary_expression_target=True,
        )
        fallback_reasons.extend(var_fb_reasons)

        return ResolvedSceneAssets(
            scene_index=scene.index,
            channel_slug=ch.channel_slug,
            character_id=char_entry.character_id,
            character_name=char_entry.name,
            variant_id=matched_var_id,
            character_asset=char_asset,
            accessory_id=accessory_id,
            accessory_asset=accessory_asset,
            used_character_fallback=used_char_fallback,
            used_variant_fallback=used_var_fallback,
            fallback_reasons=tuple(fallback_reasons),
            visible_actor_assets=None,
        )

    def resolve_storyboard(
        self,
        channel_slug: str,
        storyboard: Sequence[StoryboardScene],
    ) -> tuple[ResolvedSceneAssets, ...]:
        """Resolves every scene in `storyboard` deterministically."""
        if not storyboard:
            raise PermanentJobError("Cannot resolve assets for an empty storyboard.")
        return tuple(self.resolve_scene(channel_slug, scene) for scene in storyboard)

    def stage_for_render(
        self,
        *,
        channel_slug: str,
        storyboard: Sequence[StoryboardScene],
        work_dir: Path,
        staging_subdir: str = "assets",
        include_channel_elements: bool = True,
    ) -> StagedAssetsResult:
        """Selectively stages ONLY the needed visual assets into `<work_dir>/assets/`.

        Validates all resolutions and paths BEFORE copying a single file so failed
        resolutions leave zero partial staged files.
        """
        if not work_dir.exists() or not work_dir.is_dir():
            raise PermanentJobError(f"Worker work_dir not found for staging: {work_dir}")
        if work_dir.is_symlink():
            raise PermanentJobError("Worker work_dir must not be a symlink.")
        resolved_work_dir = work_dir.resolve()

        clean_subdir = _validate_relative_asset_path(staging_subdir, "staging_subdir")
        staging_root_candidate = resolved_work_dir / Path(*clean_subdir.split("/"))
        resolved_staging_root = _assert_no_symlink_escape(
            staging_root_candidate, resolved_work_dir, "staging_subdir"
        )

        # Phase 1: resolve everything before any filesystem writes
        scene_resolutions = self.resolve_storyboard(channel_slug, storyboard)
        element_assets = (
            self.list_channel_elements(channel_slug) if include_channel_elements else ()
        )

        needed_specs: dict[str, AssetFileSpec] = {}
        for res in scene_resolutions:
            if res.visible_actor_assets is not None:
                for actor_res in res.visible_actor_assets:
                    needed_specs[actor_res.character_asset.relative_path] = actor_res.character_asset
                    if actor_res.accessory_asset is not None:
                        needed_specs[actor_res.accessory_asset.relative_path] = actor_res.accessory_asset
            else:
                if res.character_asset is not None:
                    needed_specs[res.character_asset.relative_path] = res.character_asset
                if res.accessory_asset is not None:
                    needed_specs[res.accessory_asset.relative_path] = res.accessory_asset
        for el in element_assets:
            needed_specs[el.relative_path] = el

        # Re-validate every source & destination path (including case-folded collision check)
        copy_plan: list[tuple[str, Path, Path]] = []
        seen_destinations: set[str] = set()
        for rel_path in sorted(needed_specs.keys()):
            spec = needed_specs[rel_path]
            src = _assert_no_symlink_escape(
                spec.absolute_path, self._manifest.assets_root, f"source:{rel_path}"
            )
            if not src.is_file() or src.stat().st_size <= 0:
                raise PermanentJobError(f"Source asset missing or empty before staging: {rel_path}")
            dst_candidate = resolved_staging_root / Path(*rel_path.split("/"))
            dst = _assert_no_symlink_escape(
                dst_candidate, resolved_staging_root, f"destination:{rel_path}"
            )
            dst_key = str(dst).casefold()
            if dst_key in seen_destinations:
                raise PermanentJobError(
                    f"Destination path collision detected during staging: {rel_path}"
                )
            seen_destinations.add(dst_key)
            copy_plan.append((rel_path, src, dst))

        # Phase 2: copy only the needed files into `<work_dir>/assets/...`
        staged_files: dict[str, Path] = {}
        for rel_path, src, dst in copy_plan:
            dst.parent.mkdir(parents=True, exist_ok=True)
            _assert_no_symlink_escape(dst.parent, resolved_staging_root, f"dest_parent:{rel_path}")
            shutil.copyfile(src, dst)
            if not dst.is_file() or dst.stat().st_size <= 0:
                raise PermanentJobError(f"Staged asset file is empty: {rel_path}")
            staged_files[rel_path] = dst

        return StagedAssetsResult(
            work_dir=resolved_work_dir,
            staging_root=resolved_staging_root,
            staged_files=staged_files,
            scene_resolutions=scene_resolutions,
            element_assets=element_assets,
        )
