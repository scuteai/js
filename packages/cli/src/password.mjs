// Making a password.
import { randomInt } from "node:crypto";

// Letters and digits that can't be mistaken for each other, and symbols most
// sites take.
const SETS = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "!@%^*-_=+.:"];

export function password(length, symbols = true) {
  const sets = symbols ? SETS : SETS.slice(0, 3);
  const all = sets.join("");
  for (;;) {
    const made = Array.from({ length }, () => all[randomInt(all.length)]);
    // One of each, for the sites that ask. Starting over, rather than putting
    // one in, keeps every password as likely as the next.
    if (sets.every((set) => made.some((c) => set.includes(c)))) return made.join("");
  }
}
