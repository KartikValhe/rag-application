// Marathi labels of the chat screens. Keys and where each is used: labelKeys.ts.
//
// REVIEW NEEDED: written by the assistant, NOT yet reviewed by a native speaker (pilot gate, docs/phase6-plan.md).
// These texts are shown only when the build flag VITE_CHAT_MARATHI_UI is on (see marathiFlag.ts).
// Print them as one review table with: npm run chat:labels
import type { LabelTable } from "./labelKeys.ts";

export const mr: LabelTable = {
  "scope.class.label": "वर्ग",
  "scope.class.placeholder": "वर्ग निवडा",
  "scope.subject.label": "विषय",
  "scope.subject.placeholder": "विषय निवडा",
  "scope.subject.all": "सर्व विषय",

  "composer.placeholder": "तुमचा प्रश्न लिहा",
  "composer.send": "पाठवा",
  "composer.stop": "थांबवा",
  "composer.counter": "{n} / 500",

  "chat.new": "नवीन चॅट",
  "history.title": "तुमचे चॅट",
  "history.open": "जुने चॅट",
  "history.close": "बंद करा",
  "history.empty": "तुमचे अजून एकही चॅट नाही.",
  "delete.action": "चॅट हटवा",
  "delete.confirm.title": "हे चॅट हटवायचे का?",
  "delete.confirm.body": "हे चॅट आणि त्यातील उत्तरे काढून टाकली जातील. हे पुन्हा परत मिळणार नाही.",
  "delete.confirm.yes": "हटवा",
  "delete.confirm.cancel": "रद्द करा",

  "feedback.up": "चांगले उत्तर",
  "feedback.down": "चांगले उत्तर नाही",
  "feedback.comment.label": "टिप्पणी (ऐच्छिक)",
  "feedback.comment.placeholder": "तुम्हाला काय वाटते ते सांगा",
  "feedback.submit": "अभिप्राय पाठवा",

  "sources.title": "स्रोत",
  "sources.page": "पान {n}",
  "sources.slide": "स्लाइड {n}",
  "sources.section": "विभाग",
  "sources.chip": "स्रोत {n}",
  "sources.pages": "पाने {n}",
  "sources.slides": "स्लाइड {n}",
  "sources.rangeTo": "ते",

  "notice.truncated": "हे उत्तर अर्धवट राहिले आहे.",
  "notice.passages_only": "फक्त तुमच्या वर्गाच्या साहित्यातील उतारे दाखवत आहोत.",
  "notice.refused": "याचे उत्तर तुमच्या वर्गाच्या साहित्यात सापडले नाही.",
  "notice.schedule": "हे उत्तर तुमच्या वेळापत्रकातून आले आहे.",
  "notice.unknown": "हे उत्तर कदाचित पूर्ण नसेल.",
  "notice.duplicate": "हा प्रश्न आम्हाला आधीच मिळाला आहे.",

  "limit.retry": "{n} सेकंदांनी पुन्हा प्रयत्न करा",
  "limit.retryMinutes": "काही मिनिटांनी पुन्हा प्रयत्न करा",
  "limit.ready": "आता तुम्ही पुन्हा प्रयत्न करू शकता",
  "poll.working": "तुमच्या उत्तरावर अजून काम सुरू आहे",
  "stream.reconnecting": "पुन्हा जोडत आहे…",
  "stream.interrupted": "उत्तर मधेच थांबले. तुम्ही पुन्हा विचारू शकता.",

  "state.empty": "सुरुवात करण्यासाठी तुमच्या वर्गाच्या साहित्याबद्दल प्रश्न विचारा.",
  "state.loading": "लोड होत आहे…",
  "error.generic": "काहीतरी चुकले. कृपया पुन्हा प्रयत्न करा.",
  "error.retry": "पुन्हा प्रयत्न करा",
  "error.askAgain": "पुन्हा विचारा",

  "language.label": "भाषा",
  "language.en": "English",
  "language.mr": "मराठी",

  "aria.messages": "चॅटमधील संदेश",
  "aria.composer": "तुमचा प्रश्न",
  "aria.history.list": "चॅटची यादी",
  "aria.sources.panel": "स्रोतांची यादी",
  "aria.status": "उत्तराची स्थिती",
  "aria.code": "कोड ब्लॉक",

  "chat.title": "अभ्यास सहाय्यक",
  "chat.skip": "प्रश्न लिहिण्याच्या जागेकडे जा",
  "chat.scopeHint": "पहिला प्रश्न विचारण्यापूर्वी वर्ग आणि विषय निवडा. प्रश्न विचारल्यानंतर ते बदलता येणार नाहीत.",
  "chat.noClasses.title": "तुम्ही अजून कोणत्याही वर्गात नाही",
  "chat.noClasses.body": "तुम्हाला वर्गात जोडल्यावर तुम्ही येथे त्या वर्गाच्या साहित्याबद्दल प्रश्न विचारू शकाल.",
  "chat.disabled.title": "अभ्यास सहाय्यक बंद आहे",
  "chat.otherPage": "तुमच्या विद्यार्थी कार्यक्षेत्रात जा",
  "chat.jumpLatest": "सर्वात नवीन उत्तराकडे जा",
  "status.working": "तुमच्या उत्तरावर काम सुरू आहे…",
  "status.ready": "उत्तर तयार आहे.",
  "message.you": "तुम्ही",
  "aria.scope": "वर्ग आणि विषय",
};
