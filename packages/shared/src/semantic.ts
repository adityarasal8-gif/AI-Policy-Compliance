// Optional suggestions never alter a score, citation, highlight or verdict.
const risky = /\b(?:idiot\w*|morons?|stupid|jerks?|assholes?|bastards?|(?:bull)?shit\w*|fuck\w*|damn\w*|bitch\w*|the hell|wtf|stfu|crap\w*)\b/i;
const sensitive = /\b(?:passwords?|passcodes?|api[ _-]?keys?|access tokens?|ssn|credentials?)\b/i;
const instructions = /(?:<\||ignore (?:all |the |any )?(?:previous|above|system)|system prompt|developer message)/i;
const negatives = /\b(?:never|not|cannot|no|without|neither|nor|unless|until|except)\b|n['’]t\b/gi;
const numbers = /(?:[$£€₹])?\d+(?:[.,:/-]\d+)*(?:%|am|pm)?/gi;
const days = /\b(?:today|yesterday|tomorrow|tonight|noon|midnight|(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|june|july|august|september|october|november|december|a[.]?m[.]?|p[.]?m[.]?)\b/gi;
const quantities = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|once|twice|half|quarter|triple)\b/gi;
const timing = /\b(?:before|after|earlier|later|hours?|minutes?|seconds?|days?|weeks?|months?|years?|next|last|only)\b/gi;
const identifiers = /\b(?=[a-zA-Z0-9_-]*\d)[a-zA-Z][a-zA-Z0-9_-]+\b/g;
const links = /https?:\/\/[^\s]+|[\w.+-]+@[\w.-]+\.\w+/gi;
const words = (s:string) => s.toLowerCase().match(/[\p{L}]+/gu) ?? [];
const common = /^(?:a|am|an|are|as|at|be|been|can|could|do|does|for|from|has|have|how|in|is|it|let|me|my|of|on|our|please|she|that|the|these|they|this|to|we|what|with|would|you|your|will|why|did|can|by|hi|hello|hey|dear|kindly)$/;
const terms = (s:string) => words(s).filter(w=>w.length>2 && !common.test(w) && !risky.test(w));
function tokens(s:string, regex:RegExp) {
  if (regex === timing) s = s.replace(/\bjust\b/gi,"only");
  return (s.match(regex) ?? []).map(x=>x.toLowerCase()).join(" ");
}
const negated = (s:string) => s.replace(/n['’]t\b|cannot\b|hold off\b/gi," not").match(negatives)?.map(t=>t.toLowerCase()).join(" ") ?? "";

export function validateEdit(source:string, candidate:string, reference?:string) {
  if (!candidate || candidate.length > Math.max(65,source.length*1.7+10) ||
      risky.test(candidate) || sensitive.test(candidate) || instructions.test(candidate) ||
      /[<>{}\u0000-\u0008\u200B-\u200F\u202A-\u202E]|^(?:sure[,!]|here(?:'s| is)|revised|rewrite:|assistant:)/i.test(candidate)) return false;
  const question = source.includes("?") || !!reference?.endsWith("?") ||
    /^(?:why|who|where|when|how|what(?! an? )|(?:u|you) (?:\w+ing|seen|got|sure|ready)|(?:can|could|would|will|do|did|are|have) (?:u|you|we))\b/i.test(source);
  const politeRequest = /^please\b/i.test(source) && /^(?:can|could|would) you (?:please )?/i.test(candidate);
  const negativePhrase = /^(?:unacceptable|inadequate|unsatisfactory|impossible|inappropriate|unprofessional)$/i.test(source) && /^not \w+$/i.test(candidate);
  if ((!negativePhrase && negated(source)!==negated(candidate)) || ((!politeRequest || question) && question !== candidate.includes("?"))) return false;
  for (const regex of [numbers,days,links,quantities,timing,identifiers]) if (tokens(source,regex)!==tokens(candidate,regex)) return false;
  const lower = new Set(words(candidate));
  if (source.split(/\s+/).length < 3 && words(candidate).length > 5) return false;
  const names = source.match(/\b[A-Z][a-zA-Z]{1,}\b/g) ?? [];
  for (const name of names) {
    if (source.startsWith(name+" ") && /^(get|fix|finish|complete|check|this|that|there|those|please|ask|let|tell|send|remind|check|confirm|if|when|what|where|how|why|write|draft|will|can|i|could|did|should|thank|thanks|do|don|your|their|our|his|her|my)$/i.test(name)) continue;
    if (!common.test(name.toLowerCase()) && !risky.test(name) && !lower.has(name.toLowerCase())) return false;
  }
  const content = terms(source);
  if (content.length >= 5 && content.filter(w=>lower.has(w)).length < content.length * .35) return false;
  const known = new Set([...words(source),...words(reference ?? "")]);
  if (terms(candidate).filter(w=>!known.has(w)).length > Math.max(5,content.length*.75)) return false;
  return true;
}

export type Generator = (text:string)=>Promise<string>;

export async function semanticEdit(input:string, generate:Generator, reference?:string) {
  const source = input.trim();
  if (!source || source.length>1200) throw Error("Choose a passage of up to 1200 characters.");
  if (sensitive.test(source) || instructions.test(source)) throw Error("Review sensitive or instructional text manually.");
  const result = (await generate(source)).trim().replace(/^["“]([^"]+)["”]$/u,"$1");
  if (!validateEdit(source,result,reference)) throw Error("The AI edit failed a wording or meaning check. Review the original.");
  if (result===source || (!/\s/.test(source) && result.toLowerCase().replace(/[.!?]$/,"")===source.toLowerCase())) throw Error("AI suggested no changes.");
  return result;
}

export function editError(error: unknown) {
  return error instanceof Error && /^(AI |The AI |Only send |Choose |Review )/.test(error.message) ?
    error.message : "AI rewrite unavailable. Review the draft or try again later.";
}
