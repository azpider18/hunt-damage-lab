"""Consistency checks on the scraped data."""
from __future__ import annotations

from .damage import CARD_DISTANCE_M, KNOWN_EXCEPTIONS, damage_at


def card_damage(w: dict) -> float | None:
    """Real in-game card damage (cardStats.Damage)."""
    return (w.get("cardStats") or {}).get("Damage")


def validate_card_damage(weapons: dict, constants: dict) -> dict:
    """Recomputes the in-game card 'Damage' (hit to torso_upper at 10 m) for single-projectile weapons."""
    ok, mismatch, known, skipped, shotguns = 0, [], [], [], 0
    for slug, w in sorted(weapons.items()):
        card = card_damage(w)
        calc = damage_at(w, constants, "torso_upper", CARD_DISTANCE_M)
        if card is None or calc is None:
            skipped.append(slug)
            continue
        if w.get("pellets"):  # the card reflects pellet spread: not modeled
            shotguns += 1
            continue
        if calc == card:
            ok += 1
            continue
        item = {"slug": slug, "damageSource": w.get("damageSource"), "calculated": calc, "card": card}
        if slug in KNOWN_EXCEPTIONS:
            known.append({**item, "reason": KNOWN_EXCEPTIONS[slug]})
        else:
            mismatch.append(item)
    return {"rule": f"floor_f32(perHitDamage x zones.torso_upper[damageSource] x falloff({CARD_DISTANCE_M} m)) == cardStats.Damage",
            "ok": ok, "mismatch": mismatch, "known_exceptions": known, "shotguns_not_compared": shotguns,
            "skipped": skipped}
