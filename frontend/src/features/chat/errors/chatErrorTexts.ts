// Display texts for every chat error code, in English and Marathi. This is the ONLY place for these texts.
// Server texts of HTTP errors are never shown: the screen shows these, keyed by code.
// "{n}" is the only slot. It stands for a number of seconds and appears only for codes with retry seconds.
//
// REVIEW NEEDED: the Marathi texts below were written by the assistant and have NOT had a native-speaker
// review (pilot gate, docs/phase6-plan.md 4.4). Do not show Marathi to real students before sign-off.
// A reviewer can read this file as a table: code, English, Marathi.

export const MARATHI_NEEDS_NATIVE_REVIEW = true;

export interface ChatErrorText {
  en: string;
  mr: string;
}

export const CHAT_ERROR_TEXTS: Record<string, ChatErrorText> = {
  // ----- HTTP codes (docs/api/phase6.md section 5.1) -----
  permission_denied: {
    en: "You do not have permission to use this.",
    mr: "हे वापरण्याची परवानगी तुमच्याकडे नाही.",
  },
  not_found: {
    en: "We could not find this. It may have been removed.",
    mr: "हे सापडले नाही. ते काढून टाकले असावे.",
  },
  missing_token: {
    en: "Your session has ended. Please sign in again.",
    mr: "तुमचे सत्र संपले आहे. कृपया पुन्हा लॉग इन करा.",
  },
  invalid_token: {
    en: "Your session has ended. Please sign in again.",
    mr: "तुमचे सत्र संपले आहे. कृपया पुन्हा लॉग इन करा.",
  },
  file_too_large: {
    en: "Your message is too large to send. Please make it shorter.",
    mr: "तुमचा संदेश पाठवण्यासाठी खूप मोठा आहे. कृपया तो लहान करा.",
  },
  invalid_message: {
    en: "Please type a question.",
    mr: "कृपया तुमचा प्रश्न लिहा.",
  },
  message_too_long: {
    en: "Your question is too long. Please make it shorter.",
    mr: "तुमचा प्रश्न खूप मोठा आहे. कृपया तो लहान करा.",
  },
  duplicate_request: {
    en: "This question was already sent. Reload the chat to see its answer.",
    mr: "हा प्रश्न आधीच पाठवला गेला आहे. उत्तर पाहण्यासाठी चॅट पुन्हा लोड करा.",
  },
  chat_rate_limit_exceeded: {
    en: "You are asking too quickly. Please wait {n} seconds and try again.",
    mr: "तुम्ही खूप वेगाने प्रश्न विचारत आहात. कृपया {n} सेकंद थांबा आणि पुन्हा प्रयत्न करा.",
  },
  chat_daily_limit_reached: {
    en: "You have reached today's limit of questions. Please try again later.",
    mr: "आजची प्रश्नांची मर्यादा संपली आहे. कृपया नंतर पुन्हा प्रयत्न करा.",
  },
  chat_stream_in_progress: {
    en: "An answer is still being written. Please wait until it is finished.",
    mr: "एक उत्तर अजून लिहिले जात आहे. ते पूर्ण होईपर्यंत कृपया थांबा.",
  },
  chat_busy: {
    en: "The study assistant is busy. Please try again in {n} seconds.",
    mr: "अभ्यास सहाय्यक सध्या व्यस्त आहे. कृपया {n} सेकंदांनी पुन्हा प्रयत्न करा.",
  },
  conversation_rate_limit_exceeded: {
    en: "You have started too many new chats in the last hour. Please wait a while.",
    mr: "तुम्ही गेल्या तासात खूप नवीन चॅट सुरू केल्या आहेत. कृपया थोडा वेळ थांबा.",
  },
  internal_error: {
    en: "Something went wrong. Please try again later.",
    mr: "काहीतरी चुकले. कृपया नंतर पुन्हा प्रयत्न करा.",
  },
  chat_disabled: {
    en: "The study assistant is switched off for your school.",
    mr: "तुमच्या शाळेसाठी अभ्यास सहाय्यक बंद केला आहे.",
  },
  service_unavailable: {
    en: "The study assistant is not available right now. Please try again in a few minutes.",
    mr: "अभ्यास सहाय्यक सध्या उपलब्ध नाही. कृपया काही मिनिटांनी पुन्हा प्रयत्न करा.",
  },
  invalid_cursor: {
    en: "This list is out of date. Please reload it.",
    mr: "ही यादी जुनी झाली आहे. कृपया ती पुन्हा लोड करा.",
  },
  comment_too_long: {
    en: "Your comment is too long. Please make it shorter.",
    mr: "तुमची टिप्पणी खूप मोठी आहे. कृपया ती लहान करा.",
  },
  invalid_setting: {
    en: "One of the settings is not valid.",
    mr: "यातील एक सेटिंग वैध नाही.",
  },
  provider_not_allowed: {
    en: "One of the chosen services is not allowed.",
    mr: "निवडलेल्या सेवांपैकी एक सेवा परवानगीयोग्य नाही.",
  },
  token_budget_invalid: {
    en: "The daily budget must be a whole number above zero.",
    mr: "दैनिक मर्यादा ही शून्यापेक्षा मोठी पूर्ण संख्या असावी.",
  },
  token_budget_above_platform_ceiling: {
    en: "The daily budget is above the highest value allowed.",
    mr: "दैनिक मर्यादा परवानगी असलेल्या कमाल मूल्यापेक्षा जास्त आहे.",
  },

  // ----- stream error codes (section 5.2); internal_error above is shared -----
  schedule_unavailable: {
    en: "The timetable cannot be read right now. Please try again in a few minutes.",
    mr: "वेळापत्रक सध्या वाचता येत नाही. कृपया काही मिनिटांनी पुन्हा प्रयत्न करा.",
  },
  answer_unavailable: {
    en: "The assistant is not available right now. Please try again later.",
    mr: "सहाय्यक सध्या उपलब्ध नाही. कृपया नंतर पुन्हा प्रयत्न करा.",
  },
  stream_interrupted: {
    en: "The answer stopped part-way. Please ask again.",
    mr: "उत्तर मधेच थांबले. कृपया पुन्हा विचारा.",
  },
  search_unavailable: {
    en: "Your class material cannot be searched right now. Please try again later.",
    mr: "तुमचे वर्गाचे साहित्य सध्या शोधता येत नाही. कृपया नंतर पुन्हा प्रयत्न करा.",
  },
  search_busy: {
    en: "The study assistant is busy. Please try again in a moment.",
    mr: "अभ्यास सहाय्यक सध्या व्यस्त आहे. कृपया थोड्या वेळाने पुन्हा प्रयत्न करा.",
  },
  search_timeout: {
    en: "Searching your class material took too long. Please try again.",
    mr: "वर्गाचे साहित्य शोधायला खूप वेळ लागला. कृपया पुन्हा प्रयत्न करा.",
  },

  // ----- codes of our own (not in the contract): generic cases and local failures -----
  unknown_error: {
    en: "Something went wrong. Please try again.",
    mr: "काहीतरी चुकले. कृपया पुन्हा प्रयत्न करा.",
  },
  invalid_request: {
    en: "That request was not valid. Please check it and try again.",
    mr: "ती विनंती वैध नव्हती. कृपया तपासून पुन्हा प्रयत्न करा.",
  },
  rate_limited: {
    en: "Too many requests. Please wait {n} seconds and try again.",
    mr: "खूप विनंत्या झाल्या. कृपया {n} सेकंद थांबा आणि पुन्हा प्रयत्न करा.",
  },
  network_error: {
    en: "We could not reach the server. Check your connection and try again.",
    mr: "सर्व्हरशी संपर्क होऊ शकला नाही. तुमचे इंटरनेट तपासा आणि पुन्हा प्रयत्न करा.",
  },
  request_cancelled: {
    en: "The request was cancelled.",
    mr: "विनंती रद्द करण्यात आली.",
  },
  unexpected_response: {
    en: "We got an answer we could not read. Please try again.",
    mr: "मिळालेले उत्तर वाचता आले नाही. कृपया पुन्हा प्रयत्न करा.",
  },
};
