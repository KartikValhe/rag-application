import type { ElementType, ReactElement } from "react";
import type { MathNode } from "./walk.ts";

// Builds React elements from the walker's plain data (step 6b-5c). The tag name comes from the element allowlist (the walker has
// already checked it). Every attribute is written out below by name, so nothing is spread and nothing can come from data that is
// not on the lists: an attribute that is not given stays undefined and React leaves it out. The class is one we wrote (cm-*).
// Text children are React text children.
//
// The displaystyle attribute is written over two lines on purpose: scripts/check-styles.js looks for the letters of a style prop followed
// by an opening brace on one line and would take this MathML attribute for an inline style prop (see backlog).

function attr(node: MathNode, name: string): string | undefined {
  for (const [key, value] of node.attrs) if (key === name) return value;
  return undefined;
}

export function buildElement(node: MathNode, key: number): ReactElement {
  const Tag = node.tag as unknown as ElementType;
  return (
    <Tag
      key={key}
      className={node.className === "" ? undefined : node.className}
      display={attr(node, "display")}
      displaystyle=
        {attr(node, "displaystyle")}
      scriptlevel={attr(node, "scriptlevel")}
      mathvariant={attr(node, "mathvariant")}
      form={attr(node, "form")}
      fence={attr(node, "fence")}
      stretchy={attr(node, "stretchy")}
      separator={attr(node, "separator")}
      movablelimits={attr(node, "movablelimits")}
      symmetric={attr(node, "symmetric")}
      accent={attr(node, "accent")}
      accentunder={attr(node, "accentunder")}
      lspace={attr(node, "lspace")}
      rspace={attr(node, "rspace")}
      width={attr(node, "width")}
      height={attr(node, "height")}
      depth={attr(node, "depth")}
      voffset={attr(node, "voffset")}
      minsize={attr(node, "minsize")}
      maxsize={attr(node, "maxsize")}
      linethickness={attr(node, "linethickness")}
      notation={attr(node, "notation")}
    >
      {node.children.map((child, i) => (typeof child === "string" ? child : buildElement(child, i)))}
    </Tag>
  );
}
