import { useState, useCallback } from 'react';
import { API_BASE } from '../../../api';

export interface Attachment {
  id: string;
  name: string;
  type: 'image' | 'video' | 'audio' | 'document' | 'code' | 'folder';
  size?: string;
  url?: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  attachments?: Attachment[];
  model?: string;
}

const INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: 'm1',
    sender: 'assistant',
    text: "Welcome to Eva OS\nI'm your autonomous AI Operating System. How can I assist you with your project today?",
    timestamp: 'Just now',
  },
];

export function useChat() {
  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_MESSAGES);
  const [chatInput, setChatInput] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);

  const sendMessage = useCallback(async (overrideText?: string) => {
    const textToSend = overrideText !== undefined ? overrideText : chatInput;
    if (!textToSend.trim() && attachments.length === 0) return;

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      sender: 'user',
      text: textToSend.trim(),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      attachments: [...attachments],
    };

    setMessages(prev => [...prev, userMsg]);
    setChatInput('');
    setAttachments([]);

    let replyText: string | null = null;
    const selectedModelRaw = localStorage.getItem('ff.model.v1');
    const selectedModelObj = selectedModelRaw ? JSON.parse(selectedModelRaw) : null;
    const selectedModel = selectedModelObj?.id;
    const selectedProvider = selectedModelObj?.provider === 'local'
      ? (/LM Studio/i.test(selectedModelObj?.description ?? '') ? 'lmstudio' : 'ollama')
      : selectedModelObj?.provider === 'claude' ? 'anthropic' : selectedModelObj?.provider;

    try {
      const res = await fetch(`${API_BASE}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: textToSend.trim(),
          provider: selectedProvider,
          model: selectedModel,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        if (data.text && !data.text.startsWith('Received your message')) {
          replyText = data.text;
        }
      }
    } catch (e) {}

    replyText ||= `The selected model (${selectedModel || 'configured default'}) did not return a reply. Check its connection and API settings.`;

    const assistantMsg: ChatMessage = {
      id: `msg-${Date.now() + 1}`,
      sender: 'assistant',
      text: replyText,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
    setMessages(prev => [...prev, assistantMsg]);
  }, [chatInput, attachments]);

  const clearChat = useCallback(() => {
    setMessages([]);
  }, []);

  const addAttachment = useCallback((item: Attachment) => {
    setAttachments(prev => [...prev, item]);
  }, []);

  const removeAttachment = useCallback((id: string) => {
    setAttachments(prev => prev.filter(a => a.id !== id));
  }, []);

  return {
    messages,
    setMessages,
    chatInput,
    setChatInput,
    attachments,
    addAttachment,
    removeAttachment,
    webSearchEnabled,
    setWebSearchEnabled,
    sendMessage,
    clearChat,
  };
}
