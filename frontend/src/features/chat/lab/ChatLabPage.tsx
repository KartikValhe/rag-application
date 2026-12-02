import React from "react";
import { LanguageRadioGroup } from "../components/LanguageRadioGroup";
import { LABEL_KEYS, LABEL_WHERE, type LabelKey } from "../i18n/labelKeys";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { langAttr } from "../i18n/language";
import { useChatLabels } from "../i18n/useChatLabels";
import AnswerRenderingLab from "./AnswerRenderingLab";
import MathRenderingLab from "./MathRenderingLab";
import HistoryLab from "./HistoryLab";
import LayoutLab from "./LayoutLab";
import LimitsLab from "./LimitsLab";
import SourcesLab from "./SourcesLab";

// DEVELOPMENT-ONLY render lab for the chat screens (route /dev/chat-lab, registered in App.tsx only when import.meta.env.DEV).
// It never calls the backend. The "Answer rendering" section (6b-5b) shows the answer renderer on samples, pasted text and a stream; the "Maths" section (6b-5c) shows the maths renderer on the whole corpus; the "Sources" section (6b-8) shows the number chips and the sources panel; the "Limits" section (6b-9) shows fake countdowns and a poller you step by hand; the "History and feedback" section (6b-10) shows history rows, feedback controls and the confirmation dialog on fake data; the "Chat layout" section (6b-13) shows the new page layout on a fake controller.
// The marker below is how the build test proves this page is not in a production build.
const LAB_MARKER = "CHAT_RENDER_LAB_MARKER";

// Real Marathi for the typography check: conjunct-heavy words, a long paragraph and a numbered list.
const CONJUNCT_WORDS = ["विद्यार्थ्यांसाठी", "प्रश्नोत्तरे", "समीकरणाच्या", "द्वितीयक", "सिद्धांत", "उत्तरपत्रिका"];
const LONG_PARAGRAPH =
  "विद्यार्थ्यांसाठी हा अभ्यास सहाय्यक वर्गाच्या साहित्यातून प्रश्नोत्तरे तयार करतो. समीकरणाच्या दोन्ही बाजूंना समान संख्येने गुणले किंवा भागले, तर समीकरणाचे उत्तर बदलत नाही. उदाहरणार्थ, २x + ३ = ११ हे समीकरण सोडवताना आधी दोन्ही बाजूंतून ३ वजा करा, मग दोन्ही बाजूंना २ ने भागा. यामुळे x ची किंमत ४ मिळते. प्रत्येक पायरी नीट लिहिली, तर चूक सापडणे सोपे जाते आणि उत्तरपत्रिकेत पूर्ण गुण मिळतात.";
const NUMBERED_LIST = [
  "समीकरणाच्या दोन्ही बाजू तपासा.",
  "सारख्या पदांची बेरीज किंवा वजाबाकी करा.",
  "अज्ञात संख्येचा गुणक दोन्ही बाजूंना भागा.",
  "मिळालेले उत्तर मूळ समीकरणात ठेवून पडताळा करा.",
];

const AREAS: string[] = [...new Set(LABEL_KEYS.map((key) => key.split(".")[0]))];

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="mb-8 rounded-lg border border-border bg-surface-card p-4">
    <h2 className="mb-3 text-lg font-semibold text-text">{title}</h2>
    {children}
  </section>
);

const ChatLabPage: React.FC = () => {
  const { t, language } = useChatLabels();
  return (
    <main data-marker={LAB_MARKER} className="mx-auto max-w-3xl px-4 py-6 text-text">
      <h1 className="mb-1 text-2xl font-bold">Chat render lab</h1>
      <p className="mb-6 text-sm text-text-muted">Development only. No backend calls. Current UI language: {language}.</p>

      <Section title="Chat language (the Settings radio group)">
        <h3 id="lab-chat-language" className="mb-2 text-sm font-semibold">
          Chat language
        </h3>
        <LanguageRadioGroup labelledBy="lab-chat-language" />
        <p className="mt-3 text-sm" lang={langAttr(language)}>
          {t("composer.placeholder")} / {t("composer.send")} / {t("sources.page", { n: 3 })} / {t("limit.retry", { n: 12 })}
        </p>
      </Section>

      <Section title="Labels by area (English and Marathi, both always shown)">
        {AREAS.map((area) => (
          <div key={area} className="mb-5">
            <h3 className="mb-2 text-sm font-semibold uppercase text-text-muted">{area}</h3>
            <ul className="divide-y divide-border-subtle">
              {LABEL_KEYS.filter((key) => key.split(".")[0] === area).map((key: LabelKey) => (
                <li key={key} className="py-2">
                  <p className="break-all text-xs text-text-subtle">{key}</p>
                  <p lang="en">{en[key]}</p>
                  <p lang="mr">{mr[key]}</p>
                  <p className="text-xs text-text-muted">{LABEL_WHERE[key]}</p>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </Section>

      <Section title="Devanagari typography (lang=mr)">
        <p className="mb-2 text-sm text-text-muted">Conjunct-heavy words:</p>
        <p lang="mr" className="mb-4 text-xl">
          {CONJUNCT_WORDS.join(" · ")}
        </p>
        <p className="mb-2 text-sm text-text-muted">A long paragraph:</p>
        <p lang="mr" className="mb-4">
          {LONG_PARAGRAPH}
        </p>
        <p className="mb-2 text-sm text-text-muted">A numbered list:</p>
        <ol lang="mr" className="mb-4 list-decimal space-y-1 pl-6">
          {NUMBERED_LIST.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
        <p className="mb-2 text-sm text-text-muted">Narrow column (long words must wrap, not overflow):</p>
        <p lang="mr" className="w-32 rounded-md border border-border-subtle p-2">
          विद्यार्थ्यांसाठीप्रश्नोत्तरेसमीकरणाच्यासिद्धांत
        </p>
      </Section>

      <AnswerRenderingLab />

      <MathRenderingLab />

      <SourcesLab />

      <LimitsLab />

      <HistoryLab />

      <LayoutLab />

      <Section title="The lang attribute of data (langAttr)">
        <ul className="space-y-1 text-sm">
          {["en", "mr", "hi", "unknown"].map((code) => (
            <li key={code}>
              data language <code>{code}</code> gives lang=<code>{String(langAttr(code))}</code>
            </li>
          ))}
        </ul>
      </Section>
    </main>
  );
};

export default ChatLabPage;
