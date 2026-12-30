// Map rendered text back to editable positions. Gmail divides a single sentence
// among inline elements, even when the draft looks like unformatted text.
type Point = {node:Text; offset:number};
const protectedContent = '.gmail_signature,.gmail_quote,[data-smartmail="gmail_signature"],[contenteditable="false"],img,hr,video,iframe,object';
const hidden = /[\u200B\uFEFF]/;
const space = /\s/;
const normalize = (s:string) => s.replace(/[\u200B\uFEFF]/g,"").replace(/\s+/g," ");
const boundary = "\u0000";

export function indexBody(root:HTMLElement) {
  let text = "";
  const points: (Point | null)[] = [];
  function gap() {
    if (!text || text.endsWith(" ") || text.endsWith(boundary)) return;
    text+=" ";
    points.push(null);
  }
  function visit(node:Node) {
    if (node instanceof Text) {
      const data=node.data;
      for (let i=0;i<data.length;i++) {
        const c=data[i];
        if (hidden.test(c)) continue;
        if (space.test(c)) {
          if (text.endsWith(" ")) continue;
          text+=" ";
        } else text+=c;
        points.push({node,offset:i});
      }
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const style=getComputedStyle(node);
    if (node.matches(protectedContent) || style.display==="none" || style.visibility==="hidden") {
      text+=boundary;
      points.push(null);
      return;
    }
    if (node.tagName==="BR") {gap();return;}
    const block=!["inline","contents","inline-block"].includes(style.display);
    if (block) gap();
    node.childNodes.forEach(visit);
    if (block) gap();
  }
  root.childNodes.forEach(visit);

  function range(from:number,to:number) {
    const first=points[from], last=points[to-1];
    if (!first || !last || to<=from) return null;
    const range=new Range();
    range.setStart(first.node,first.offset);
    range.setEnd(last.node,last.offset+1);
    return range;
  }
  return {
    highlights(quote:string, spans:[number,number][]) {
      const needle=normalize(quote);
      const matches:Range[]=[];
      if (!needle || needle.includes(boundary)) return matches;
      const offsets=spans.length ? spans.map(([a,b])=>[
        normalize(quote.slice(0,a)).length,normalize(quote.slice(0,b)).length
      ]) : [[0,needle.length]];
      for (let i=text.indexOf(needle); i>=0; i=text.indexOf(needle,i+needle.length)) {
        for (const [a,b] of offsets) {
          const match=range(i+a,i+b);
          if (match) matches.push(match);
        }
      }
      return matches;
    },
    replace(quote:string, replacement:string) {
      const needle=normalize(quote);
      const start=text.indexOf(needle);
      if (!needle || needle.includes(boundary) || start<0 || !replacement.trim()) return false;
      // Keep unchanged words and their existing rich formatting at either end.
      let left=0, right=0;
      while (left<needle.length && needle[left]===replacement[left]) left++;
      while (left>0 && needle[left-1]!==" ") left--;
      while (right<Math.min(needle.length,replacement.length)-left &&
             needle.at(-1-right)===replacement.at(-1-right)) right++;
      while (right && needle.at(-right)!==" " &&
             !(needle.at(-right-1)===" " && replacement.at(-right-1)===" ")) right--;
      if (left+right>=needle.length) {left=0;right=0;}
      const target=range(start+left,start+needle.length-right);
      if (!target || !root.isConnected || !root.isContentEditable) return false;
      // Never silently strip an embedded link, attachment or protected reply.
      if (target.startContainer.parentElement?.closest("a") ||
          target.endContainer.parentElement?.closest("a") ||
          target.cloneContents().querySelector("a,"+protectedContent)) return false;
      const selection=window.getSelection();
      if (!selection) return false;
      root.focus({preventScroll:true});
      if (document.activeElement!==root || !root.contains(target.commonAncestorContainer)) return false;
      selection.removeAllRanges();
      selection.addRange(target);
      const before=root.innerText;
      // Chrome's native editing transaction preserves Undo and notifies Gmail.
      const insert=replacement.slice(left,replacement.length-right);
      document.execCommand(insert?"insertText":"delete",false,insert);
      return before!==root.innerText;
    }
  };
}
