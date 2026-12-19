import { Character } from "@charivo/core";

/**
 * Utility for converting character information into a system prompt
 */
export class CharacterPromptBuilder {
  static buildSystemPrompt(character: Character): string {
    // A description is often written as a fragment with no full stop, and
    // run straight into the personality it reads as one sentence.
    const description = character.description?.trim();
    const identity = [
      `You are ${character.name}.`,
      description && endSentence(description),
      character.personality?.trim(),
    ]
      .filter((part) => !!part)
      .join(" ");

    return `${identity}

Respond naturally in plain text with no bracketed emotion tags or control markup.`;
  }

  static buildSystemPromptOrDefault(character?: Character): string {
    if (character) {
      return this.buildSystemPrompt(character);
    }
    return `You are a helpful assistant.

Respond naturally in plain text with no bracketed emotion tags or control markup.`.trim();
  }
}

/**
 * Adds a full stop when the text ends on a letter or digit, closing quotes or
 * brackets after it included ("Momo"). Anything else (a stop, an emoji, "~",
 * a colon) already ends the text its own way.
 */
function endSentence(text: string): string {
  return /[\p{L}\p{M}\p{N}]["'”’)\]」』）]*$/u.test(text) ? `${text}.` : text;
}
