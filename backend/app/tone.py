"""Local intent and slot based rewrites. No draft text is cached or sent to a model API."""
import re

from .embeddings import encoder

# A profanity used as a noun can stand for a task, a problem or a deliverable.
# Use surrounding context to disambiguate only when syntax doesn't determine it.
CONTEXTS = {
    "task": "Please finish the assigned work and complete this task by the deadline.",
    "issue": "Please investigate this error and resolve the issue that is causing a problem.",
    "material": "Please send the requested information and share these documents for review.",
}
REQUEST = re.compile(
    r"(?:(?:please|kindly|just|now) +|(?:can|could|would|will) you (?:please )?|"
    r"(?:i|we) (?:want|need|expect) you to ){0,3}"
    r"(?P<action>do|get|finish|complete|deliver|send|forward|email|share|submit|review|check|fix|"
    r"resolve|address|correct|handle|sort out|deal with|look into|take care of|update|prepare|"
    r"stop|remove|redo|explain|give|respond to|reply to|prioritize|process|approve|return) +"
    r"(?P<object>.+)", re.I)
COMPLETION = re.compile(
    r"(?:(?:i|we) (?:want|need|expect)|(?:please |kindly )?get|"
    r"(?:can|could|would|will) you (?:please )?get|(?:i|we) need you to get) +"
    r"(?P<object>.+?) +(?:to be +)?(?P<result>done|finished|completed|resolved|fixed|sorted out|sent|reviewed)"
    r"(?P<tail>.*)", re.I)
RESULTS = {"done": "complete", "completed": "complete", "finished": "finish", "fixed": "fix",
           "resolved": "resolve", "sorted out": "resolve", "sent": "send", "reviewed": "review"}
NOUN = re.compile(
    r"\b(this|that|the|my|our|your) +<noun>(?= *(?:$|(?:right now|immediately|asap|today|tomorrow|"
    r"now|by|before|after|from|on|in|for|to|at|with|within|out|and|done|fixed|finished|completed|"
    r"resolved|sent|reviewed|sorted|is|was|has|needs|off|as soon as|to be)\b))", re.I)


def implied_object(action: str, context: str) -> str:
    if action in {"complete", "finish", "prioritize", "redo", "get"}:
        return "task"
    if action in {"fix", "correct", "resolve", "address", "sort out", "look into"}:
        return "issue"
    if action == "stop":
        return "activity"
    if action in {"send", "share", "forward", "email", "submit", "give"}:
        return "material"
    model = encoder()
    if model:
        scores = model.index(list(CONTEXTS.values())) @ model.encode([context])[0]
        if max(scores) >= .35:
            return list(CONTEXTS)[int(scores.argmax())]
    return "matter"


def rewrite_request(sentence: str, matches: list[tuple[int, int, str]]) -> str | None:
    """Rebuild a whole request while keeping explicit names, actions and timing intact."""
    if not matches or len(sentence) > 1200 or "<noun>" in sentence.lower():
        return None
    clean = sentence
    # Work backwards so all slices refer to the original, including masked terms.
    for start, end, word in reversed(matches):
        if re.fullmatch(r"(?:bull|horse)?sh+[i1!*]+t|crap", word):
            substitute = "<noun>"
        elif (word in {"damn", "damned", "stupid", "crappy"} or word.endswith("tty")
              or (word.startswith("f") and word.endswith(("ing", "in")))):
            substitute = ""
        elif re.search(r",\s*(?:you )?$", clean[:start], re.I) and not clean[end:].strip(" !?."):
            clean = clean[:clean.rindex(",", 0, start)]
            continue
        else:
            return None
        clean = clean[:start] + substitute + clean[end:]
    clean = re.sub(r"[ \t]+", " ", clean.strip(" .!?"))
    greeting = re.match(r"(?:hi |hey |dear )?[\w'-]+, +", clean, re.I)
    prefix = greeting[0] if greeting else ""
    clean = clean[len(prefix):]
    if re.fullmatch(r"(?:please )?get (?:your|our) <noun> together", clean, re.I):
        return prefix + "Let’s agree on priorities and get back on track."
    # Preserve questions, passive requirements and negation as distinct intents.
    late = re.fullmatch(r"(?:why (?:the hell )?is|why isn['’]t) (.+?) (?:still )?(?:not )?(?:done|finished|complete)(.*)", clean, re.I)
    if late and ("not " in clean.lower() or re.match(r"why isn['’]t", clean, re.I)):
        target = late[1].replace("<noun>", "task")
        if "<noun>" in late[2]:
            return None
        return prefix + f"Could you explain what is delaying {target}{late[2]}?"
    passive = re.fullmatch(r"((?:this|that|the|our|your) .+?) (?:needs to be|must be|has to be) (done|sent|finished|completed|fixed|resolved|reviewed)(.*)", clean, re.I)
    if passive:
        clean = f"get {passive[1]} {passive[2]}{passive[3]}"
    negative = re.match(r"(?:please )?(?:don['’]t|do not|never) +", clean, re.I)
    if negative:
        clean = clean[negative.end():]
    if re.search(r"\b(?:not|never|no|don['’]t|won['’]t|can['’]t|cannot)\b", clean, re.I):
        return None
    completion = COMPLETION.fullmatch(clean)
    if completion and (not completion["tail"] or completion["tail"].startswith(" ")):
        action = RESULTS[completion["result"].lower()]
        obj = completion["object"] + completion["tail"]
    elif request := REQUEST.fullmatch(clean):
        action = request["action"].lower()
        obj = request["object"]
    else:
        return None
    if action == "do" and "<noun>" in obj:
        action = "complete"
    if action == "complete":
        obj = re.sub(r"^(this|that|the) thing\b", r"\1 task", obj, flags=re.I)
    obj = re.sub(r" +or (?:i|we)(?:['’]ll| will) (?:fire you|have you fired|ruin your career)\b.*$", "", obj, flags=re.I)
    if not obj.strip() or obj.lower() in {"this", "that", "the", "my", "your", "our"}:
        return None
    if "<noun>" in obj:
        if NOUN.search(obj):
            noun = implied_object(action, clean.replace("<noun>", ""))
            obj = NOUN.sub(lambda match: match[1] + " " + noun, obj)
        obj = obj.replace("<noun> ", "")
        if "<noun>" in obj:
            return None
    if obj[:1].isupper() and obj.split()[0] in {"This", "That", "The", "Your", "Our"}:
        obj = obj[:1].lower() + obj[1:]
    # Keep explicit dates and deadlines, including those in a second clause.
    obj = re.sub(r"\b(?:immediately|right now|asap|now)$", "right away", obj, flags=re.I)
    if negative:
        if sentence.lower().startswith(("please don't ", "please don’t ")):
            return prefix + "Please don't " + action + " " + obj + "."
        return prefix + f"Please do not {action} {obj}."
    if re.match(r"^(?:can|could|would|will) you ", clean, re.I):
        return prefix + ("could" if prefix else "Could") + f" you please {action} {obj}?"
    return prefix + ("please" if prefix else "Please") + f" {action} {obj}."
