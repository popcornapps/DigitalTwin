import { Send, Bot, User, Cpu, Loader2, MessageSquarePlus, Square } from 'lucide-react';
import { useState, useRef, useEffect } from 'react';
import { useFilter } from '../context/FilterContext';
import { useCopilot } from '../context/CopilotContext';
import { renderChatText } from '../lib/renderChatText';

export default function AiCopilot() {
  const [inputVal, setInputVal] = useState('');
  const { selectedPersona } = useFilter();
  // Chat state AND the in-flight request live in the provider (above the
  // router), so a running request keeps streaming even after navigating away
  // from this tab. `streamingStarted` is distinct from `isSending`: true only
  // once the AI's bubble has actually started growing, so the "generating..."
  // placeholder disappears the moment real content arrives.
  const {
    messages, startNewChat, scrollPositionRef,
    isSending, streamingStarted, sendMessage, stopStreaming,
  } = useCopilot();

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // True only for this component instance's very first render - lets the
  // effect below tell "just mounted/remounted" (restore where the user left
  // off) apart from "a message was actually added" (snap to the latest one).
  const isFirstRenderRef = useRef(true);
  // Tracks the previous isSending value so the focus effect below can tell
  // "a request just finished" (true -> false) apart from every other render.
  const wasSendingRef = useRef(false);

  // NOTE: deliberately NO abort-on-unmount - leaving this page must NOT cancel
  // an in-flight request; it keeps running in the provider and the answer is
  // there when the user returns.

  const handleStop = () => stopStreaming();
  // startNewChat already stops any in-flight stream (see CopilotContext).
  const handleNewChat = () => startNewChat();

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (isFirstRenderRef.current) {
      // Remounted (e.g. navigated back to this tab) - restore the scroll
      // position from before, rather than resetting to the top or jumping
      // to the bottom.
      container.scrollTop = scrollPositionRef.current;
      isFirstRenderRef.current = false;
      return;
    }
    // A message was actually added (the user's own, or the AI's reply), or
    // the "generating..." indicator just appeared/disappeared - keep the
    // latest content in view, like any chat UI.
    container.scrollTop = container.scrollHeight;
    scrollPositionRef.current = container.scrollTop;
  }, [messages, isSending, scrollPositionRef]);

  useEffect(() => {
    // Only right after a reply finishes (true -> false), and only if the
    // user hasn't since focused something else on the page (the persona
    // selector, a different tab, etc.) - re-focusing would yank them out of
    // whatever they're doing. The input being disabled while sending already
    // blurs it to <body> in every browser, so "nothing else has focus" is
    // the correct signal that it's safe to bring focus back here.
    if (wasSendingRef.current && !isSending) {
      const active = document.activeElement;
      if (active === document.body || active === inputRef.current) {
        inputRef.current?.focus();
      }
    }
    wasSendingRef.current = isSending;
  }, [isSending]);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    // Continuously remember where the user has scrolled to - e.g. if they
    // scroll up to reread something and then switch tabs, that position (not
    // the bottom) is what should be restored on return.
    scrollPositionRef.current = e.currentTarget.scrollTop;
  };

  const handleSend = () => {
    const text = inputVal.trim();
    if (!text || isSending) return;
    setInputVal('');
    // Fire-and-forget into the provider: the request (and its streamed answer)
    // now lives above the router, so it survives leaving this page.
    sendMessage(text, selectedPersona);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') handleSend();
  };

  return (
    <div className="max-w-5xl mx-auto h-[calc(100vh-8rem)] flex flex-col pt-2">
      <div className="mb-4 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-3">
             <Cpu className="text-blue-600 dark:text-blue-400" /> AI Manufacturing Copilot
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1.5">Natural Language to Manufacturing Insights across all running batches</p>
        </div>
        <button
           onClick={handleNewChat}
           className="flex items-center gap-2 px-3 py-2 rounded-md text-sm font-semibold text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 hover:bg-gray-50 hover:dark:bg-gray-800 transition-colors shrink-0"
        >
           <MessageSquarePlus size={16} /> New Chat
        </button>
      </div>

      <div className="flex-1 bg-white dark:bg-gray-900 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 flex flex-col overflow-hidden">
         <div ref={scrollContainerRef} onScroll={handleScroll} className="flex-1 overflow-y-auto p-6 space-y-6">
            {messages.map((chat, idx) => (
               <div key={idx} className={`flex gap-4 ${chat.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                  {chat.sender === 'ai' && (
                     <div className="w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center text-blue-700 dark:text-blue-400 shrink-0">
                        <Bot size={18} />
                     </div>
                  )}
                  <div className={`px-5 py-3.5 rounded-2xl max-w-[85%] sm:max-w-[75%] whitespace-pre-wrap text-sm leading-relaxed ${
                     chat.sender === 'user' ? 'bg-blue-600 text-white rounded-br-sm shadow-sm' : 'bg-gray-50 dark:bg-gray-800 text-gray-800 dark:text-gray-200 border border-gray-100 dark:border-gray-800 rounded-bl-sm shadow-sm'
                  }`}>
                     {chat.sender === 'ai' ? renderChatText(chat.text) : chat.text}
                  </div>
                  {chat.sender === 'user' && (
                     <div className="w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center text-gray-600 dark:text-gray-400 shrink-0">
                        <User size={18} />
                     </div>
                  )}
               </div>
            ))}
            {isSending && !streamingStarted && (
               <div className="flex gap-4 justify-start">
                  <div className="w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center text-blue-700 dark:text-blue-400 shrink-0">
                     <Bot size={18} />
                  </div>
                  <div className="px-5 py-3.5 rounded-2xl rounded-bl-sm bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-800 shadow-sm text-gray-400 dark:text-gray-500">
                     <Loader2 size={16} className="animate-spin" />
                  </div>
               </div>
            )}
         </div>
         <div className="p-4 bg-gray-50 dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700">
            <div className="flex items-center gap-3 bg-white dark:bg-gray-900 p-2 rounded-lg border border-gray-300 dark:border-gray-600 shadow-sm focus-within:ring-2 focus-within:ring-blue-500 focus-within:border-blue-500">
               <input
                  ref={inputRef}
                  type="text"
                  className="flex-1 bg-transparent px-3 py-1.5 outline-none text-gray-800 dark:text-gray-200 text-sm placeholder-gray-400 dark:placeholder-gray-500"
                  placeholder="Ask a manufacturing question... (e.g. Any batches in critical state right now?)"
                  value={inputVal}
                  onChange={(e) => setInputVal(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={isSending}
               />
               {isSending ? (
                  <button
                     className="p-2 bg-gray-700 hover:bg-gray-800 text-white rounded-md transition-colors"
                     onClick={handleStop}
                     title="Stop generating"
                     aria-label="Stop generating"
                  >
                     <Square size={18} />
                  </button>
               ) : (
                  <button
                     className="p-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white rounded-md transition-colors"
                     onClick={handleSend}
                     disabled={!inputVal.trim()}
                     aria-label="Send message"
                  >
                     <Send size={18} />
                  </button>
               )}
            </div>
         </div>
      </div>
    </div>
  );
}
