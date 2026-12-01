"""Damage model (data extracted from the game builds).

hit_damage(zone, d)   = floor_f32(perHitDamage x zone[damageSource] x falloff(d))
total_damage(zone, d) = hit_damage x pellets (1 unless it is a shotgun)

- falloffCurve: [meters, multiplier] points; linear between points, flat before the first and after the last.
- The game computes in float32 and truncates (e.g. Sparks 115 x 1.3 = 149.5 -> 149, Lebel 102 x 1.3 = 132.6 -> 132).
- Validated against the real in-game card (cardStats.Damage = hit to torso_upper at 10 m): 116/122 single-projectile
  weapons exact; the 6 exceptions have special mechanics (KNOWN_EXCEPTIONS).
- Shotguns: the card reflects pellet spread at 10 m, so total_damage is the upper bound (every pellet hits).
"""
from __future__ import annotations

import math
import struct

CARD_DISTANCE_M = 10
ZONES = ("head", "torso_upper", "torso", "arm_left", "arm_right", "leg_left", "leg_right")


KNOWN_EXCEPTIONS = {
    "crossbow": "bolt card value differs by 1",
    "crossbow-deadeye": "bolt card value differs by 1",
    "hand-crossbow": "bolt card value differs by 3",
    "quad-derringer": "multi-barrel card value",
    "shredder": "special fire mode",
    "throwing-spear": "thrown weapon",
}


def f32(x: float) -> float:
    """Rounds a Python float to float32 precision (the game's arithmetic)."""
    return struct.unpack("f", struct.pack("f", x))[0]


def floor_f32(a: float, b: float, c: float) -> int:
    return math.floor(f32(f32(f32(a) * f32(b)) * f32(c)))


def falloff_at(curve: list[list[float]] | None, meters: float) -> float:
    if not curve:
        return 1.0
    if meters <= curve[0][0]:
        return float(curve[0][1])
    for (x0, y0), (x1, y1) in zip(curve, curve[1:]):
        if meters <= x1:
            return y0 + (y1 - y0) * (meters - x0) / (x1 - x0)
    return float(curve[-1][1])


def zone_multiplier(constants: dict, zone: str, damage_source: str | None) -> float | None:
    if not damage_source:
        return None
    return (constants.get("zones", {}).get(zone) or {}).get(damage_source)


def hit_damage(weapon: dict, constants: dict, zone: str, meters: float, curve=None) -> int | None:
    """Damage of a single hit (one pellet for shotguns)."""
    per_hit = weapon.get("perHitDamage") or weapon.get("baseDamage")
    mult = zone_multiplier(constants, zone, weapon.get("damageSource"))
    if per_hit is None or mult is None:
        return None
    c = curve if curve is not None else weapon.get("falloffCurve")
    return floor_f32(per_hit, mult, falloff_at(c, meters))


def damage_at(weapon: dict, constants: dict, zone: str, meters: float, curve=None) -> int | None:
    """Total damage of one shot with every pellet hitting."""
    h = hit_damage(weapon, constants, zone, meters, curve)
    return None if h is None else h * (weapon.get("pellets") or 1)


def hits_to_kill(dmg: float | None, health: float) -> int | None:
    if not dmg or dmg <= 0:
        return None
    return int(-(-health // dmg))  # ceil
