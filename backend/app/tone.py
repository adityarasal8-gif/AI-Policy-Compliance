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
    if len(sentence) > 1200 or "<noun>" in sentence.lower():
        return None
    clean = sentence
    # Work backwards so all slices refer to the original, including masked terms.
    for start, end, word in reversed(matches):
        if re.fullmatch(r"(?:bull|horse)?sh+[i1!*]+t|crap", word):
            substitute = "<noun>"
        elif word == "the hell":
            substitute = ""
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

# Roles used while parsing a sentence. A person is never an expendable modifier.
PERSON = re.compile(r"(?:idiot|moron|jerk|a[s$*]{2}(?:hole)?|(?:dumb|jack|smart)a[s$*]{2}|"
                    r"arsehole|bastard|prick|dickhead|cunt|cocksucker|douchebag|shithead|"
                    r"(?:mother[ -]?)?f.*(?:er|head|wit|face))s?|b[i1!*]+tch(?:es)?")
THING = re.compile(r"(?:bull|horse|dip)?sh+[i1!*]+ts?|crap")
QUESTION = re.compile(r"^(?:why|where|when|what(?! an?\b)|which|who|how|are|is|have|has|did|does|can|could|would|will|do you)\b", re.I)
ACTOR = r"(?:this|that|the|these|those) (?:person|people)"


# Distinguish an insult used as a modifier from a subject ("that ... keeps").
ROLE_NOUN = re.compile(
    r"\s+((?:best |close |new |former |old |senior |junior |project |team |account |sales |support |"
    r"product |software |finance |marketing |regional |business |legal )*"
    r"(?:friend|colleague|coworker|co-worker|manager|supervisor|boss|leader|lead|partner|associate|"
    r"teammate|worker|employee|intern|trainee|applicant|candidate|consultant|engineer|designer|"
    r"developer|tester|analyst|director|assistant|representative|client|customer|supplier|vendor|"
    r"contractor|neighbor|neighbour|student|teacher|brother|sister|guy|woman|man|lawyer|person)s?)\b", re.I)
POSSESSIVE = {"mine":"my", "yours":"your", "his":"his", "hers":"her", "theirs":"their", "ours":"our"}


def _neutral_roles(sentence, matches):
    """Handle adjacent modifiers, vocatives and grammatical subjects separately."""
    parts = []
    cursor = 0
    for start, end, word in matches:
        if start < cursor:
            continue
        lead = sentence[cursor:start]
        tail = sentence[end:]
        before = sentence[:start]
        value = ""
        if PERSON.fullmatch(word):
            plural = word.endswith("s") and not word.endswith(("ass", "$$", "**"))
            value = "people" if plural else "person"
            role = ROLE_NOUN.match(tail)
            relation = re.match(r"\s+([\w-]+(?: [\w-]+){0,2}) of (mine|yours|hers|his|ours|theirs)\b", tail, re.I)
            if relation and re.search(r"\b(?:this|that|those|these|an?) $", lead, re.I):
                lead = re.sub(r"\b(?:this|that|those|these|an?) $", "", lead, flags=re.I)
                value = POSSESSIVE[relation[2].lower()] + " " + relation[1]
                end += relation.end()
            elif role:
                value = ""
                lead = re.sub(r"\ban $", "an " if role[1][0].lower() in "aeiou" else "a ", lead, flags=re.I)
            elif re.match(r"\s*,", tail) and re.fullmatch(r"(?:you )?", lead, re.I):
                lead = ""
                end += tail.index(",")+1
                value = ""
            elif re.search(r"\byou\s+(?:stupid\s+)?$", before, re.I) and tail.strip(" !?."):
                value = ""
            elif re.search(r",\s*(?:you\s+)?$", lead, re.I) and not tail.strip(" !?."):
                lead = lead[:lead.rindex(",")]
                value = ""
            elif not before.strip() and tail.lstrip().startswith(","):
                value = ""
                end += tail.index(",")+1
            elif re.search(r"\ban $", lead, re.I):
                lead = lead[:-3] + "a "
        elif THING.fullmatch(word):
            value = "matter"
            if re.search(r"\b(?:this|that|it)\s+$", before, re.I):
                if re.match(r"\s+(?:makes?|does|did|is|was|has|seems?|sounds?|looks?|keeps?|can|will|needs?|works?|happens?)\b", tail, re.I):
                    value = ""
                elif re.search(r"\b(?:do|doing|finish|complete)\s+(?:this|that) $", before, re.I):
                    value = "task"
                elif re.search(r"\b(?:approv(?:e[ds]?|ing)|review(?:ing)?|send(?:ing)?|sent|read(?:ing)?|write|wrote|share|forward)\s+(?:this|that) $", before, re.I):
                    value = "material"
                else:
                    value = "issue"
            elif re.search(r"\b(?:is|are|was|were|sounds?|looks?|seems?)\s+(?:total |complete |utter )?$", before, re.I):
                value = "worth revisiting"
            elif re.search(r"\b(?:the|my|your|our)\s+$", before, re.I):
                value = "work"
        elif word == "wtf" or word.startswith("what "):
            value = "what" if tail.strip("?! .") else "what happened"
        elif word.startswith("shut") or word == "stfu":
            value = "please let me finish"
        elif word.startswith("pissed"):
            value = "frustrated"
        elif word.startswith(("piss ", "go to", "screw ")):
            value = "please give me some space"
        elif word.startswith("f") and word.endswith("ed"):
            up = re.match(r"\s+up\b", tail, re.I)
            if up:
                end += up.end()
                if re.search(r"\b(?:is|are|was|were) $", lead, re.I):
                    value = "in need of attention"
                else:
                    value = "made a mistake with" if tail[up.end():].strip(" .!?") else "made a mistake"
            else:
                value = "in trouble"
        elif word in {"stupid", "crappy"} or word.endswith("tty"):
            if not re.search(r"\byou $", before, re.I):
                value = "questionable" if tail.strip(" .!?") else "unhelpful"
        elif word.startswith("f") and not word.endswith(("in", "ing")):
            if re.search(r"\bthe $", lead, re.I):
                lead = lead[:-4] + " "
            elif re.match(r"\s+(?:you|off)\b", tail, re.I):
                value = "please give me some space"
                end += re.match(r"\s+(?:you|off)\b", tail, re.I).end()
            elif not before:
                value = "I have concerns about" if tail.strip(" .!?") else "I’m frustrated"
        parts.extend([lead, value])
        cursor = end
    parts.append(sentence[cursor:])
    clean = re.sub(r"[ \t]+", " ", "".join(parts)).strip(" ,.!?")
    clean = re.sub(r"\b(?:a|an) (?:questionable )?person\b", "a person", clean, flags=re.I)
    clean = re.sub(r"\b(this|that|these|those|the) questionable (person|people)\b", r"\1 \2", clean, flags=re.I)
    clean = re.sub(r"\b(?:the )?matter happens\b", "mistakes happen", clean, flags=re.I)
    return re.sub(r"\s+([,;:])", r"\1", clean)


def _reframe(clean: str) -> str | None:
    """Reconstruct the speech act around the action, keeping its complements verbatim."""
    def full(pattern):
        return re.fullmatch(pattern, clean, re.I)

    if m := full(r"let['’]s see what (.+?) (is|are) up to (?:these days|lately|recently)"):
        aux = "has" if m[2].lower() == "is" else "have"
        return f"Let’s see what {m[1]} {aux} been up to lately."
    observation = full(
        rf"(?:(?:are |can |do |did |have )?you (?:seeing|see|seen|notice|noticed|watching)|"
        rf"(?:look at|watch)) ({ACTOR}) (.+)")
    if observation:
        actor, action = observation.groups()
        repeated = re.fullmatch(r"doing whatever (he|she|they) (?:wants?|likes?|pleases?)(.*)", action, re.I)
        if repeated:
            who = repeated[1].lower()
            verb, wants = ("are", "want") if who == "they" else ("is", "wants")
            return f"Have you noticed that {who} {verb} doing whatever {who} {wants}{repeated[2]}?"
        intro = "Did you notice" if clean.lower().startswith("did ") else "Have you noticed"
        return f"{intro} {actor.lower()} {action}?"

    if m := full(r"(?:can|could|would|will) you (?:please )?(?:tell|ask) (.+?) to (.+)"):
        return f"Could you please ask {m[1]} to {m[2]}?"
    if m := full(r"(?:please )?(?:tell|ask) (.+?) to (.+)"):
        return f"Please ask {m[1]} to {m[2]}."
    if full(r"(?:please )?(?:don['’]t|do not|never) be (?:such )?(?:a )?(?:person|unhelpful)"):
        return "Please reconsider your approach."
    if m := full(r"stop being (?:such )?(?:a )?(?:person|unhelpful)(?: and (.+))?"):
        return f"Please {m[1]}." if m[1] else "Please reconsider your approach."
    if full(r"(?:why )?are you (?:such |so )?(?:a )?(?:person|unhelpful)|what (?:is|was) wrong with you"):
        return "Could you explain your reasoning?"
    if m := full(r"([\w'-]+)(?: (?:are|is|am) not| (?:isn|aren)['’]t|['’](?:re|s|m) not) (?:a )?(?:person|unhelpful)"):
        who = m[1]
        possessive = {"you":"your", "he":"his", "she":"her", "they":"their", "we":"our", "i":"my own"}
        return f"I respect {possessive.get(who.lower(), who + '’s')} judgment."
    if full(r"are you kidding me|(?:can|could) you believe (?:this|that) person|what (?:a )?person"):
        return "Could you help me understand what happened?"
    if full(r"what"):
        return "What happened?"
    if m := full(r"(?:i|we) (?:don['’]t|do not) want (.+?) (touching|handling|accessing|changing|editing|working on) (.+)"):
        verb = {"working on": "work on", "handling": "handle", "changing": "change"}
        action = verb.get(m[2].lower(), m[2].lower().removesuffix("ing"))
        return f"Please do not let {m[1]} {action} {m[3]}."
    if full(r"(?:please )?shut up"):
        return "Please let me finish."
    if full(r"you (?:people )?are people"):
        return "I disagree with your team’s approach."
    if m := full(r"(you|he|she|they|we|i)(?: are| is| am|['’]re|['’]s|['’]m)? (?:being |such |so |really )*(?:a )?(?:person|people|unhelpful)(?: (?:who|for) (.+))?"):
        subject = m[1].lower()
        if m[2]:
            if re.search(r"\bfor ", clean, re.I):
                return f"I have concerns about {m[2]}."
            return f"I’m concerned that {subject} {m[2]}."
        if subject == "i":
            return "I made a mistake."
        possessive = {"you":"your", "he":"his", "she":"her", "they":"their", "we":"our"}[subject]
        return f"I disagree with {possessive} approach."
    if m := full(r"([\w'-]+) (?:is|was) (?:such )?a person(?: for (.+))?"):
        detail = f" regarding {m[2]}" if m[2] else ""
        return f"I have concerns about {m[1]}’s approach{detail}."
    if m := full(r"(?:i(?: am|['’]m) (?:sick|tired) of|i can['’]t believe|i cannot believe) (.+)"):
        return f"I’m concerned about {m[1]}." if re.search(r"\bof ", clean, re.I) else f"I’m concerned that {m[1]}."
    if m := full(r"(?:i|we) (?:don['’]t|do not) give a matter(?: about (.+))?"):
        who = "We" if clean.lower().startswith("we ") else "I"
        return f"{who} would prefer to deprioritize {m[1] or 'this'}."
    if m := full(r"(this|that|it) (?:is|was) (?:complete |utter |total |absolute |a piece of |a load of )?(?:matter|worth revisiting|unhelpful|a mess)"):
        return f"I have concerns about {m[1].lower()}."
    if m := full(r"(this|that|it) (?:makes no sense|does(?:n['’]t| not) make sense)(.*)"):
        return f"Could you clarify the reasoning behind {m[1].lower()}{m[2]}?"
    if m := full(r"why (?:are|were) you doing (.+)"):
        return f"Could you explain why you {'were' if 'were' in clean.lower().split() else 'are'} doing {m[1]}?"
    if m := full(r"(?:you are|you['’]re) (?:such )?a questionable (.+)"):
        return f"I have concerns about your approach as a {m[1]}."
    if m := full(rf"({ACTOR}) (?:is|are|was|were) (?:a )?(?:person|people|unhelpful)"):
        return "I have concerns about their approach."
    if m := full(rf"i (?:hate|can['’]t stand) ({ACTOR})"):
        return f"I’m finding it difficult to work with {m[1]}."
    if m := full(rf"({ACTOR}) (.+)"):
        actor = re.sub(r"^that ", "the ", m[1].lower())
        if re.match(r"(?:doing|making|ignoring|working|changing|trying|missing|sending) ", m[2], re.I):
            return f"I’m concerned about {actor} {m[2]}."
        return f"I’m concerned that {actor} {m[2]}."
    if m := full(r"(?:you )?(?:can['’]t|cannot) (?:even )?do (this|that|it) right"):
        return f"Could we review how to do {m[1].lower()} correctly?"
    if full(r"matter"):
        return "Let’s take another look at this"
    if full(r"person|people|you|you are|a person"):
        return "I disagree with that approach."
    return None


def rewrite_sentence(sentence: str, matches: list[tuple[int, int, str]]) -> str:
    request = rewrite_request(sentence, matches)
    if request:
        return request
    clean = _neutral_roles(sentence, matches)
    if not clean:
        return "I’m frustrated with this situation."
    clean = re.sub(r"^u\b", "you", clean, flags=re.I)
    clean = re.sub(r"^(can|did|do|are|have|could) u\b", r"\1 you", clean, flags=re.I)
    # A vocative or offensive aside can precede the actual instruction.
    command = re.sub(r"^you (?=(?:please |send |fix |finish |get |check |review |complete ))", "", clean, flags=re.I)
    if command != clean or re.match(r"^(?:send|fix|finish|complete|get|review|check) ", command, re.I):
        request = rewrite_request(command, [])
        if request:
            return request
    greeting = re.match(r"(?:(?i:hi|hey|hello|dear)\b[^,\n]{0,60}|[A-Z][\w’-]{1,28}),\s+", clean)
    if greeting:
        body = clean[greeting.end():]
        revised = _reframe(body)
        if revised:
            return greeting[0] + (revised if revised.startswith("I") else revised[0].lower() + revised[1:])
    result = _reframe(clean) or clean
    result = result[:1].upper() + result[1:]
    if result.endswith((".", "?", "!")):
        return result
    if QUESTION.match(result) or sentence.rstrip().endswith("?"):
        return result + "?"
    return result + ("!" if sentence.rstrip().endswith("!") else ".")
