"""Count explicit phrases in archived reviews and retain their source excerpts."""
import re

from ..db import product_query


def patterns(rows):
    return [(label, re.compile(expression, re.I)) for label, expression in rows]


PROBLEMS = patterns([
    ("Charger missing", r"(?:charger|charging (?:unit|adapter)).{0,65}(?:not included|not in(?: the)? box|missing|isn['’]t included)|(?:no|without (?:a |the)?|lacked|does not come with(?: a)?).{0,24}(?:wall charger|charging unit)|no la incluye"),
    ("Charging or power failures", r"(?:would not|would never|won['’]t|cannot|failed to|stopped)\s+(?:charge|turn on|power on|working)|(?:battery|speaker) (?:died|stopped working)"),
    ("Short battery life", r"battery.{0,35}(?:drains|doesn['’]t last|short life|won['’]t last)|battery life.{0,16}(?:poor|terrible|disappointing)"),
    ("Pairing or connection trouble", r"(?:won['’]t|wouldn['’]t|couldn['’]t|failed to|can['’]t) (?:pair|connect)|disconnect(?:s|ed|ing)|connection drop"),
    ("Sound distortion or muffling", r"\b(?:distorted|distortion|muffled|tinny|crackling|too quiet)\b"),
    ("Weak bass", r"(?:no|weak|little|not enough) bass|bass.{0,14}(?:weak|lacking)"),
    ("Setup or instructions", r"(?:confusing|unclear|missing|no) (?:setup |user )?instructions|difficult to (?:set up|configure)"),
])
STRENGTHS = patterns([
    ("Positive sound feedback", r"(?:great|excellent|good|clear|impressive|amazing|rich) (?:sound|audio)|sounds? (?:great|excellent|clear|amazing)"),
    ("Positive bass feedback", r"(?:good|strong|deep|great|excellent|powerful) bass"),
    ("Easy setup or pairing", r"(?:easy|simple) to (?:set up|connect|pair)|paired (?:easily|quickly)|easy pairing"),
    ("Portable size", r"\b(?:compact|portable|lightweight|easy to carry)\b"),
    ("Positive battery feedback", r"(?:good|great|excellent|long) battery life|battery (?:lasts|lasted) all day"),
])


def themes(reviews, rules):
    results = []
    for label, pattern in rules:
        found = []
        for row in reviews:
            text = " ".join((row["text"] or "").split())
            if match := pattern.search(text):
                excerpt = text[max(0, match.start() - 50):match.end() + 130].strip()
                if excerpt:
                    found.append({"id": row["review_id"], "rating": row["rating"], "content": excerpt})
        if found:
            results.append({"label": label, "review_count": len(found), "excerpts": found[:2]})
    return sorted(results, key=lambda item: (-item["review_count"], item["label"]))


def review_analysis(product_id):
    reviews = product_query(
        "SELECT review_id,rating,text FROM reviews WHERE product_id=? ORDER BY helpful_vote DESC, review_id", (product_id,),
    )
    low = [row for row in reviews if 1 <= (row["rating"] or 0) <= 3]
    high = [row for row in reviews if 4 <= (row["rating"] or 0) <= 5]
    return {"negative_review_count": len(low), "positive_review_count": len(high),
            "negative_themes": themes(low, PROBLEMS), "positive_themes": themes(high, STRENGTHS)}
