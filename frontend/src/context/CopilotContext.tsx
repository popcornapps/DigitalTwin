import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { streamCopilotMessage, ApiError, StreamAbortedError } from '../lib/api';

// Lives above the router (see App.tsx) so switching tabs/pages - which
// unmounts and remounts the AiCopilot page component - doesn't lose the chat.
// Same "lift state above the route" pattern FilterContext already uses for
// plant/persona selection. Also mirrored into sessionStorage so a full page
// refresh (which wipes all in-memory React/Context state, unlike a route
// switch) doesn't lose it either - sessionStorage specifically, not
// localStorage, so it clears itself once the browser tab/session ends
// rather than persisting indefinitely. The conversation only ever resets
// when the user explicitly clicks "New Chat" (startNewChat).

export interface ChatMessage {
  sender: 'user' | 'ai';
  text: string;
}

export const WELCOME_MESSAGE: ChatMessage = {
  sender: 'ai',
  text: 'Ask me about running batches — status, KPI predictions, process parameters, alerts, recommendations, or comparisons with historical batches. You can ask about one batch, multiple batches, or all running batches.',
};

const MESSAGES_STORAGE_KEY = 'copilot.messages';
const CONVERSATION_ID_STORAGE_KEY = 'copilot.conversationId';

function loadStoredMessages(): ChatMessage[] {
  try {
    const raw = sessionStorage.getItem(MESSAGES_STORAGE_KEY);
    if (!raw) return [WELCOME_MESSAGE];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [WELCOME_MESSAGE];
  } catch {
    return [WELCOME_MESSAGE];
  }
}

function loadStoredConversationId(): string | null {
  try {
    return sessionStorage.getItem(CONVERSATION_ID_STORAGE_KEY);
  } catch {
    return null;
  }
}

interface CopilotContextType {
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  conversationId: string | null;
  setConversationId: (val: string | null) => void;
  startNewChat: () => void;
  // Streaming now lives in the PROVIDER (not the AiCopilot page component), so
  // a request keeps running - and its answer keeps streaming into `messages` -
  // even after the user navigates away from the Copilot tab (which unmounts
  // the page). Coming back shows the completed/in-progress answer instead of a
  // "Stopped." bubble from an unmount-triggered abort.
  isSending: boolean;
  streamingStarted: boolean;
  sendMessage: (text: string, persona: string) => void;
  stopStreaming: () => void;
  // Where the chat was scrolled to - a plain ref (not state) since this is
  // never rendered, only read/written on mount and on scroll. Lives here,
  // not in the AiCopilot page component, for the same reason messages does:
  // this provider never unmounts on route navigation, so the value survives
  // switching tabs and coming back, unlike component-local state.
  scrollPositionRef: React.MutableRefObject<number>;
}

const CopilotContext = createContext<CopilotContextType | undefined>(undefined);

export function CopilotProvider({ children }: { children: React.ReactNode }) {
  const [messages, setMessages] = useState<ChatMessage[]>(loadStoredMessages);
  const [conversationId, setConversationId] = useState<string | null>(loadStoredConversationId);
  const [isSending, setIsSending] = useState(false);
  const [streamingStarted, setStreamingStarted] = useState(false);
  const scrollPositionRef = useRef(0);

  // Latest committed messages + conversationId, so sendMessage (which outlives
  // the render it was created in while a request runs) always builds history
  // and tags the conversation off the current values, not a stale closure.
  const messagesRef = useRef(messages);
  const conversationIdRef = useRef(conversationId);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { conversationIdRef.current = conversationId; }, [conversationId]);

  const abortRef = useRef<AbortController | null>(null);
  const isSendingRef = useRef(false);

  const stopStreaming = () => abortRef.current?.abort();

  const sendMessage = (text: string, persona: string) => {
    if (isSendingRef.current) return;

    // History of the conversation SO FAR (not including the message being sent
    // now) - sent explicitly because it outlives the backend's own 1-hour
    // memory; only the last few turns are actually used server-side.
    const historyForRequest = messagesRef.current.map(m => ({
      role: m.sender === 'user' ? ('user' as const) : ('assistant' as const),
      content: m.text,
    }));

    setMessages(prev => [...prev, { sender: 'user', text }]);
    isSendingRef.current = true;
    setIsSending(true);
    setStreamingStarted(false);
    const controller = new AbortController();
    abortRef.current = controller;
    let hasStartedMessage = false;

    streamCopilotMessage(text, conversationIdRef.current, persona, historyForRequest, {
      onConversationId: setConversationId,
      onChunk: (piece) => {
        if (!hasStartedMessage) {
          hasStartedMessage = true;
          setStreamingStarted(true);
          setMessages(prev => [...prev, { sender: 'ai', text: piece }]);
        } else {
          setMessages(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            next[next.length - 1] = { ...last, text: last.text + piece };
            return next;
          });
        }
      },
    }, controller.signal)
      .then(() => {
        if (!hasStartedMessage) {
          setMessages(prev => [...prev, { sender: 'ai', text: 'The AI Copilot is temporarily unavailable. Please try again shortly.' }]);
        }
      })
      .catch((err) => {
        if (err instanceof StreamAbortedError) {
          // Stop pressed, New Chat, or a stall timeout - keep whatever streamed
          // so far; only add a note if nothing had started (empty bubble) or it
          // timed out.
          if (err.reason === 'timeout') {
            setMessages(prev => [...prev, { sender: 'ai', text: err.message }]);
          } else if (!hasStartedMessage) {
            setMessages(prev => [...prev, { sender: 'ai', text: 'Stopped.' }]);
          }
        } else {
          const detail = err instanceof ApiError ? err.message : 'Something went wrong reaching the AI Copilot.';
          setMessages(prev => [...prev, { sender: 'ai', text: detail }]);
        }
      })
      .finally(() => {
        abortRef.current = null;
        isSendingRef.current = false;
        setIsSending(false);
      });
  };

  useEffect(() => {
    try {
      sessionStorage.setItem(MESSAGES_STORAGE_KEY, JSON.stringify(messages));
    } catch {
      // sessionStorage unavailable (private browsing, quota, etc.) - the chat
      // still works for the current page lifetime via in-memory state above,
      // it just won't survive a refresh. Not worth surfacing to the user.
    }
  }, [messages]);

  useEffect(() => {
    try {
      if (conversationId) {
        sessionStorage.setItem(CONVERSATION_ID_STORAGE_KEY, conversationId);
      } else {
        sessionStorage.removeItem(CONVERSATION_ID_STORAGE_KEY);
      }
    } catch {
      // See above.
    }
  }, [conversationId]);

  // conversationId reset to null here, not a freshly generated id - the
  // backend (app.copilot.conversation_store) mints a new one on the next
  // /api/copilot/chat call that's sent with no conversation_id, exactly the
  // same first-message path as this app already uses today.
  const startNewChat = () => {
    // Stop any in-flight stream first, so it can't keep writing into the
    // conversation we're about to clear.
    stopStreaming();
    setMessages([WELCOME_MESSAGE]);
    setConversationId(null);
    scrollPositionRef.current = 0;
  };

  return (
    <CopilotContext.Provider
      value={{
        messages, setMessages, conversationId, setConversationId, startNewChat,
        isSending, streamingStarted, sendMessage, stopStreaming, scrollPositionRef,
      }}
    >
      {children}
    </CopilotContext.Provider>
  );
}

export function useCopilot() {
  const context = useContext(CopilotContext);
  if (!context) {
    throw new Error('useCopilot must be used within a CopilotProvider');
  }
  return context;
}
