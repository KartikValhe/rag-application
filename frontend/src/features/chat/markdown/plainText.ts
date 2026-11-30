import type { AstNode, BlockNode, InlineNode, ListItemNode } from "./ast.ts";

// toPlainText(tree): the visible text with the markers removed. It is used for copy, aria labels and history previews.
//
// Blocks are separated by a blank line, list items by a line break, and a hard break is a line break. A list marker or
// bullet is not part of the text. Math nodes give their TeX source, cite nodes give "[S{n}]", code gives its text.

function inline(n: InlineNode): string {
  switch (n.type) {
    case "text":
    case "code":
    case "math":
      return n.text;
    case "cite":
      return `[S${n.n}]`;
    case "br":
      return "\n";
    case "strong":
    case "em":
      return n.children.map(inline).join("");
    default:
      return "";
  }
}

function block(n: BlockNode | ListItemNode): string {
  switch (n.type) {
    case "paragraph":
    case "heading":
      return n.children.map(inline).join("");
    case "codeBlock":
      return n.text;
    case "list":
      return n.children.map(block).join("\n");
    case "listItem":
      return n.children
        .map(block)
        .filter((s) => s !== "")
        .join("\n");
    case "blockquote":
      return blocks(n.children);
    default:
      return "";
  }
}

function blocks(list: Array<BlockNode | ListItemNode>): string {
  return list
    .map(block)
    .filter((s) => s !== "")
    .join("\n\n");
}

export function toPlainText(tree: AstNode): string {
  switch (tree.type) {
    case "root":
      return blocks(tree.children);
    case "paragraph":
    case "heading":
    case "codeBlock":
    case "list":
    case "listItem":
    case "blockquote":
    case "divider":
      return block(tree);
    default:
      return inline(tree);
  }
}
