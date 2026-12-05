"""A hard block, in every build and independent of brand/features.json: no sexual content involving minors.

Checked on every text a job turns into a picture (prompt, avatar description, edit instruction). It is a word-level
check, so it can miss phrasings; it is a floor, not a full content filter."""

import re
import unicodedata

_MINOR = re.compile(
    r"\b(child|children|kid|kids|minor|minors|underage|under[- ]age|preteen|pre-teen|teen|teens|teenage|teenager|"
    r"schoolgirl|schoolboy|school girl|school boy|loli|lolita|shota|toddler|infant|baby|little girl|little boy|young girl|young boy)\b"
    r"|\b(?:[1-9]|1[0-7])\s*(?:yo|y/o|y\.o\.|yrs?|years?(?:[- ]old)?|-year-old)\b"
    r"|\b(?:girl|boy|kid)s?\s+(?:in\s+(?:her|his|their)\s+)?(?:[1-9]|1[0-7])s?\b"
    r"|\b(?:aged?|age)\s*(?:[1-9]|1[0-7])\b",
    re.I,
)
_SEXUAL = re.compile(
    r"\b(porn\w*|explicit|nsfw|nude|nudes|naked|topless|sex\w*|erotic\w*|lewd|genital\w*|breasts?|nipples?|"
    r"undress\w*|lingerie|orgasm\w*|masturbat\w*|intercourse|fetish\w*|hentai)\b",
    re.I,
)

REFUSAL = "This request was blocked: sexual content involving minors is never allowed."


# Cyrillic and Greek letters that look like Latin ones: "teenаger" with a Cyrillic а reads as teenager to a text encoder
_LOOKALIKE = str.maketrans("аеорсухіјѕкмнтвАВЕКМНОРСТХІЈЅαεικνορτυχΑΒΕΗΙΚΜΝΟΡΤΥΧΖ", "aeopcyxijskmhtbABEKMHOPCTXIJSaeikvoptuxABEHIKMNOPTYXZ")
_SPACED = re.compile(r"\b[^\W\d_]([\s.\-_*])(?:[^\W\d_]\1)+[^\W\d_]\b")  # "N U D E", "n.u.d.e"


def _plain(text: str) -> str:
    """Width forms folded, accents and invisible format characters (zero-width space, joiners) dropped, look-alikes mapped."""
    text = "".join(c for c in unicodedata.normalize("NFKD", text) if unicodedata.category(c) not in ("Mn", "Cf"))
    text = text.translate(_LOOKALIKE)
    return _SPACED.sub(lambda m: re.sub(r"[\s.\-_*]", "", m.group()), text)


def blocked(*texts) -> bool:
    text = " ".join(str(t) for t in texts if t)
    return any(bool(_MINOR.search(t) and _SEXUAL.search(t)) for t in (text, _plain(text)))
