import React from 'react';

export interface MessageProps {
  from: 'user' | 'assistant';
  children: React.ReactNode;
  className?: string;
}

export const Message: React.FC<MessageProps> = ({ from, children, className = '' }) => {
  const isUser = from === 'user';
  return (
    <div
      className={`msg-row ${className}`}
      style={{
        display: 'flex',
        width: '100%',
        justifyContent: isUser ? 'flex-end' : 'flex-start',
        marginBottom: '16px',
        gap: '12px',
        alignItems: 'flex-start',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: isUser ? 'row-reverse' : 'row',
          alignItems: 'flex-start',
          gap: '12px',
          maxWidth: isUser ? '75%' : '90%',
          width: isUser ? 'auto' : '100%',
        }}
      >
        {children}
      </div>
    </div>
  );
};

export interface MessageAvatarProps {
  src?: string;
  name?: string;
  fallback?: string;
}

export const MessageAvatar: React.FC<MessageAvatarProps> = ({ src, name, fallback }) => {
  if (!src && !name && !fallback) return null;
  return (
    <div
      style={{
        width: '32px',
        height: '32px',
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'transparent',
        border: 'none',
        color: 'var(--text-primary)',
        fontSize: '12px',
        fontWeight: 600,
      }}
    >
      {src ? (
        <img src={src} alt={name || 'Avatar'} style={{ width: '100%', height: '100%', objectFit: 'contain', filter: 'var(--logo-filter)' }} />
      ) : (
        <span>{fallback || (name ? name.substring(0, 2).toUpperCase() : 'AI')}</span>
      )}
    </div>
  );
};

export interface MessageContentProps {
  children: React.ReactNode;
  variant?: 'contained' | 'flat';
  from?: 'user' | 'assistant';
  className?: string;
}

export const MessageContent: React.FC<MessageContentProps> = ({ children, variant, from = 'assistant', className = '' }) => {
  const isUser = from === 'user';
  const mode = variant || (isUser ? 'contained' : 'flat');

  const containedStyles: React.CSSProperties = isUser
    ? {}
    : {
        background: 'rgba(var(--ink), 0.05)',
        border: '1px solid rgba(var(--ink), 0.12)',
        borderRadius: '18px 18px 18px 4px',
        padding: '12px 18px',
        boxShadow: '0 2px 10px rgba(var(--shadow), 0.16)',
        color: 'var(--text-primary)',
      };

  const flatStyles: React.CSSProperties = {
    background: 'transparent',
    border: 'none',
    padding: '0',
    color: 'var(--text-primary)',
  };

  return (
    <div
      className={`message-content ${isUser ? 'user-message-bubble' : 'assistant-message-card'} ${className}`.trim()}
      style={{
        display: isUser ? 'inline-block' : 'flex',
        flexDirection: 'column',
        gap: '6px',
        maxWidth: '100%',
        fontSize: '14.5px',
        lineHeight: '1.6',
        ...(isUser ? {} : (mode === 'contained' ? containedStyles : flatStyles)),
      }}
    >
      {children}
    </div>
  );
};

