// Prints the Marathi review table (labels and error texts) as markdown, and nothing else:
//
//   npm run chat:labels
//
// Redirect it to a file to review it: npm run chat:labels > labels.md  (npm itself prints a banner unless you add --silent).
// All logic is in print_chat_labels_lib.ts. This is the only file that writes to the terminal.
import { buildReviewTable } from "./print_chat_labels_lib.ts";

process.stdout.write(`${buildReviewTable()}\n`);
