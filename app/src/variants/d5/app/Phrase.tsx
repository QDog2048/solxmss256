/**
 * 24-word phrase: creation (24 numbered words, no copy button → confirmation → 3-word quiz)
 * and entry of an existing phrase (suggested BIP39 words). The phrase stays in memory only, unless
 * the user downloads it as .txt themselves (secondary option, paper is still
 * recommended); the input accepts that file, read in the browser, never sent.
 */
import { useMemo, useRef, useState } from "react";
import {
  checkQuiz,
  isValidMnemonic,
  newMnemonic,
  quizPositions,
  suggest,
  unlock,
  WORDLIST,
} from "@/core";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { Textarea } from "../ui/textarea.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert.tsx";
import { cn } from "cn";
import { Steps } from "./parts.tsx";

const WORDS = new Set(WORDLIST);

export function PhraseGrid({ phrase }: { phrase: string }) {
  const words = phrase.split(" ");
  return (
    <ol
      className="grid grid-cols-2 border-t border-l border-border select-none sm:grid-cols-3 "
      aria-label="24 words"
    >
      {words.map((w, i) => (
        <li
          key={i}
          className="flex min-h-11 items-baseline gap-3 border-r border-b border-border px-3 py-2.5"
        >
          <span className="w-5 shrink-0 text-right font-mono text-[11px] text-faint tabular-nums">
            {String(i + 1).padStart(2, "0")}
          </span>
          <span className="font-mono text-[15px] tracking-tight">{w}</span>
        </li>
      ))}
    </ol>
  );
}

/** Copy for a phrase creation: vault (default), recovery phrase, new words of a rescue. */
export interface PhraseCopy {
  title: string;
  /** Name of the .txt file offered for download, and its first line. */
  file?: { name: string; label: string };
  intro: string;
  bullets: string[];
  quizIntro: string;
}
const MAIN_COPY: PhraseCopy = {
  title: "Write these 24 words on paper",
  intro:
    "They are your second key. You need them to take SOL out. Nobody can recover them for you.",
  bullets: [
    "Paper is safest. A downloaded file belongs offline, on a USB drive: not in a cloud folder, not next to your wallet.",
    "Keep it apart from your wallet phrase.",
    "This app never asks for it outside this page.",
  ],
  quizIntro: "A quick check that they are written down before any SOL goes in.",
  file: { name: "safevaultq-24-words.txt", label: "SafeVaultQ: your 24 words (second key of your vault)" },
};

/** File text: a commented title line, then "01 word" per line. */
export function phraseFile(phrase: string, label: string): string {
  const lines = phrase.split(" ").map((w, i) => `${String(i + 1).padStart(2, "0")} ${w}`);
  return [`# ${label}`, "# Keep this file offline. Anyone with it and your wallet can move your SOL.", "", ...lines, ""].join("\n");
}
export function downloadPhrase(phrase: string, file: { name: string; label: string }) {
  const url = URL.createObjectURL(new Blob([phraseFile(phrase, file.label)], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/**
 * Reads the words of a file: ignores "# …" lines, numbers and punctuation. Validation
 * (24 words from the BIP39 list, checksum) is the same as for typed input.
 */
export function wordsFromFile(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("#"))
    .join(" ")
    .toLowerCase()
    .match(/[a-z]+/g)
    ?.join(" ") ?? "";
}

/** Creation steps 1 and 2: show and confirm, then the quiz. `onReady` receives the verified phrase. */
export function CreatePhrase({
  onReady,
  onBack,
  copy = MAIN_COPY,
  steps = true,
}: {
  onReady: (phrase: string) => void;
  onBack: () => void;
  copy?: PhraseCopy;
  /** False inside an action card: no step counter, smaller title. */
  steps?: boolean;
}) {
  const H = steps ? "h1" : "h2";
  const titleCls = steps
    ? "d5-title mt-2 text-2xl md:text-3xl"
    : "text-lg font-medium [font-stretch:110%]";
  const [phrase] = useState(() => newMnemonic());
  const [stage, setStage] = useState<"show" | "quiz">("show");
  const [written, setWritten] = useState(false);
  const [positions] = useState(() => quizPositions());
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [focus, setFocus] = useState<number | null>(null);
  const [wrong, setWrong] = useState(false);
  const [bad, setBad] = useState<number[]>([]);

  if (stage === "show")
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          {steps && <Steps n={1} />}
          <H className={titleCls}>{copy.title}</H>
          <p className="text-muted-foreground">{copy.intro}</p>
        </div>
        <PhraseGrid phrase={phrase} />
        <div className="-mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button
            variant="outline"
            size="sm"
            className="h-11 md:h-9"
            onClick={() => downloadPhrase(phrase, copy.file ?? MAIN_COPY.file!)}
          >
            Download as .txt
          </Button>
          <span className="text-[12px] text-muted-foreground">
            Optional. Paper is still the safest copy.
          </span>
        </div>
        <ul className="flex flex-col gap-1.5 text-[13px] text-muted-foreground">
          {copy.bullets.map((b) => (
            <li key={b} className="border-l border-acid/60 pl-3">
              {b}
            </li>
          ))}
        </ul>
        <label className="flex min-h-11 cursor-pointer items-start gap-3">
          <Checkbox
            checked={written}
            onCheckedChange={(c) => setWritten(c === true)}
            className="mt-0.5"
          />
          <span className="text-sm">I wrote down all 24 words, in order.</span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            size="lg"
            disabled={!written}
            onClick={() => setStage("quiz")}
          >
            Check my words
          </Button>
          <Button size="lg" variant="ghost" onClick={onBack}>
            Cancel
          </Button>
        </div>
      </div>
    );

  const all = positions.every((p) => answers[p]?.trim());
  const submit = () => {
    if (checkQuiz(phrase, answers)) onReady(phrase);
    else {
      setWrong(true);
      setBad(
        positions.filter((p) => !checkQuiz(phrase, { [p]: answers[p] ?? "" })),
      );
    }
  };
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (all) submit();
      }}
    >
      <div className="flex flex-col gap-2">
        {steps && <Steps n={2} />}
        <H className={titleCls}>Type three words from your paper</H>
        <p className="text-muted-foreground">{copy.quizIntro}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {positions.map((p) => {
          const val = answers[p] ?? "";
          const sugg =
            focus === p
              ? suggest(val, 4).filter((w) => w !== val.trim().toLowerCase())
              : [];
          return (
            <div key={p} className="flex flex-col gap-2">
              <label
                htmlFor={`quiz-${p}`}
                className="font-mono text-[12px] text-muted-foreground"
              >
                Word #{p + 1}
              </label>
              <Input
                id={`quiz-${p}`}
                value={val}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={(wrong && bad.includes(p)) || undefined}
                onFocus={() => setFocus(p)}
                onChange={(e) => {
                  setWrong(false);
                  setAnswers((a) => ({ ...a, [p]: e.target.value }));
                }}
                className="font-mono"
              />
              {/* space reserved for suggestions: always three columns (no layout jump), on mobile only below the active field */}
              <div
                className={cn(
                  "flex flex-wrap gap-1 sm:min-h-11",
                  focus === p ? "min-h-11" : "max-sm:hidden",
                )}
                role="group"
                aria-label="Suggestions"
              >
                {sugg.map((w) => (
                  <Button
                    key={w}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-11 font-mono text-[13px]"
                    onClick={() => setAnswers((a) => ({ ...a, [p]: w }))}
                  >
                    {w}
                  </Button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {wrong && (
        <Alert variant="destructive">
          <AlertTitle>
            {bad.length === 1
              ? `Word #${bad[0]! + 1} does not match`
              : "Some words do not match"}
          </AlertTitle>
          <AlertDescription>
            Check the numbers on your paper. You can go back and look at the
            phrase again.
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="lg" type="submit" disabled={!all}>
          Confirm
        </Button>
        <Button
          size="lg"
          type="button"
          variant="ghost"
          onClick={() => setStage("show")}
        >
          See the phrase again
        </Button>
      </div>
    </form>
  );
}

/** Entry of an existing phrase. */
export function EnterPhrase({
  onDone,
  onCancel,
  compact,
  onPhrase,
  label = "Your 24 words",
  submitLabel = "Unlock",
  autoFocus,
}: {
  /** Puts the cursor in the field on open (open requested by a click). */
  autoFocus?: boolean;
  onDone: () => void;
  onCancel?: () => void;
  compact?: boolean;
  /**
   * Use other than the session (recovery phrase): receives the normalized phrase and
   * says whether it is accepted. Without it, the phrase unlocks the vault session.
   */
  onPhrase?: (phrase: string) => boolean | Promise<boolean>;
  label?: string;
  submitLabel?: string;
}) {
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** File read in the browser (never sent); the words go into the field, to be checked before submitting. */
  const loadFile = async (f: File | undefined) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!f) return;
    if (f.size > 16_384) return setFileErr("This file is too large for a list of 24 words.");
    const got = wordsFromFile(await f.text());
    if (!got) return setFileErr("No words found in this file.");
    setFileErr(null);
    setBad(false);
    setText(got);
  };
  const words = useMemo(
    () => text.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [text],
  );
  const unknown = words.filter(
    (w, i) => !WORDS.has(w) && !(i === words.length - 1 && !/\s$/.test(text)),
  );
  const last = /\s$/.test(text) ? "" : (words[words.length - 1] ?? "");
  const sugg = last && !WORDS.has(last) ? suggest(last, 5) : [];
  const submit = async () => {
    const phrase = words.join(" ");
    const okay = onPhrase
      ? isValidMnemonic(phrase) && (await onPhrase(phrase))
      : unlock(phrase);
    if (okay) {
      setText("");
      onDone();
    } else setBad(true);
  };
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (words.length === 24) void submit();
      }}
    >
      {!compact && (
        <div className="flex flex-col gap-2">
          <h1 className="d5-title text-2xl md:text-3xl">Enter your 24 words</h1>
          <p className="text-muted-foreground">
            The words you wrote down for your vault. They stay in this tab and
            are wiped when you lock or close it.
          </p>
        </div>
      )}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <label htmlFor="phrase" className="text-[13px] text-muted-foreground">
            {label}
          </label>
          <span
            className={cn(
              "font-mono text-[12px] tabular-nums",
              words.length === 24 ? "text-acid" : "text-muted-foreground",
            )}
          >
            {words.length} / 24
          </span>
        </div>
        <Textarea
          id="phrase"
          autoFocus={autoFocus}
          value={text}
          rows={compact ? 4 : 5}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={bad || unknown.length > 0 || undefined}
          onChange={(e) => {
            setBad(false);
            setText(e.target.value);
          }}
          placeholder="word word word …"
        />
        <div className="flex min-h-11 flex-wrap items-center gap-1">
          <input
            ref={fileRef}
            type="file"
            accept=".txt,text/plain"
            className="hidden"
            onChange={(e) => void loadFile(e.target.files?.[0])}
          />
          {sugg.length === 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="-ml-3 h-11 text-[13px] text-muted-foreground md:h-9"
              onClick={() => fileRef.current?.click()}
            >
              Or load a .txt file
            </Button>
          )}
          {sugg.map((w) => (
            <Button
              key={w}
              type="button"
              size="sm"
              variant="outline"
              className="h-11 font-mono text-[13px]"
              onClick={() =>
                setText(words.slice(0, -1).concat(w).join(" ") + " ")
              }
            >
              {w}
            </Button>
          ))}
        </div>
        {fileErr && <p className="text-[13px] text-destructive">{fileErr}</p>}
        {unknown.length > 0 && (
          <p className="text-[13px] text-destructive">
            Not in the word list: {unknown.slice(0, 3).join(", ")}. Check the
            spelling.
          </p>
        )}
        {bad && (
          <p className="text-[13px] text-destructive">
            {onPhrase
              ? "These 24 words do not match. Check their order and spelling."
              : "These 24 words are not a valid phrase. Check their order and spelling."}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size={compact ? "default" : "lg"}
          type="submit"
          disabled={words.length !== 24 || unknown.length > 0}
        >
          {submitLabel}
        </Button>
        {onCancel && (
          <Button
            size={compact ? "default" : "lg"}
            type="button"
            variant="ghost"
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
