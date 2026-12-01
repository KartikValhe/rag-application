import React from "react";
import { useLocation, useParams } from "react-router-dom";
import { ChatPage, type ChatPageProps } from "./ChatPage";

// The two routes of the chat (step 6b-10): /chat is a new chat, /chat/:conversationId opens a stored one. The page is keyed so that
// a different chat is a fresh page, with nothing of the one before it in memory: a stored chat by its id, a new chat by the key of
// the location (so "New chat" from /chat, which goes to the same address, starts over too). Leaving a page ends its stream.
export const ChatRoute: React.FC<Omit<ChatPageProps, "conversationId">> = (props) => {
  const { conversationId } = useParams();
  const location = useLocation();
  return <ChatPage key={conversationId ?? `new-${location.key}`} {...props} conversationId={conversationId} />;
};
