import React, { useState, useCallback, useEffect } from 'react';
import { Lock, Delete, KeyRound, ShieldAlert, CheckCircle2, Loader2 } from 'lucide-react';
import { connect } from '../connect/api';
import './AppLockOverlay.css';

interface AppLockOverlayProps {
  deviceId: string;
  desktopName?: string;
  onUnlocked: () => void;
}

export default function AppLockOverlay({ deviceId, desktopName = 'Laptop', onUnlocked }: AppLockOverlayProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [shake, setShake] = useState(false);
  const [unlockedSuccess, setUnlockedSuccess] = useState(false);
  const [useTextInput, setUseTextInput] = useState(false);

  const handleKey = useCallback((num: string) => {
    if (submitting || unlockedSuccess) return;
    setError(null);
    setPin((prev) => {
      if (prev.length >= 8) return prev;
      return prev + num;
    });
  }, [submitting, unlockedSuccess]);

  const handleBackspace = useCallback(() => {
    if (submitting || unlockedSuccess) return;
    setError(null);
    setPin((prev) => prev.slice(0, -1));
  }, [submitting, unlockedSuccess]);

  const verifyPasskey = useCallback(async (codeToVerify: string) => {
    if (!codeToVerify || codeToVerify.length < 4) {
      setError('Passkey must be at least 4 digits');
      setShake(true);
      setTimeout(() => setShake(false), 500);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await connect.unlockDevice(deviceId, codeToVerify);
      setUnlockedSuccess(true);
      setTimeout(() => {
        onUnlocked();
      }, 500);
    } catch (e) {
      setError((e as Error).message || 'Incorrect passkey. Please try again.');
      setShake(true);
      setTimeout(() => setShake(false), 500);
      setPin('');
    } finally {
      setSubmitting(false);
    }
  }, [deviceId, onUnlocked]);

  // Auto-submit when 4 or 6 digits entered if standard PIN
  useEffect(() => {
    if (pin.length === 4 || pin.length === 6) {
      // Small pause so the user sees the filled dot
      const timer = setTimeout(() => {
        void verifyPasskey(pin);
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [pin, verifyPasskey]);

  return (
    <div className="app-lock-overlay" role="dialog" aria-modal="true" aria-label="App Lock">
      <div className={`app-lock-card ${shake ? 'has-error' : ''}`}>
        <div className="app-lock-icon-wrap">
          {unlockedSuccess ? (
            <CheckCircle2 size={32} color="#10b981" />
          ) : (
            <Lock size={32} strokeWidth={1.8} />
          )}
        </div>

        <h1 className="app-lock-title">
          {unlockedSuccess ? 'App Unlocked' : 'Sakhi Locked'}
        </h1>
        <p className="app-lock-subtitle">
          {unlockedSuccess
            ? 'Welcome back to your workspace.'
            : `Locked from ${desktopName}. Enter your passkey to continue.`}
        </p>

        {error && <div className="app-lock-error">{error}</div>}

        {!useTextInput ? (
          <>
            <div className="app-lock-dots" aria-label={`${pin.length} digits entered`}>
              {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
                <div
                  key={i}
                  className={`app-lock-dot ${i < pin.length ? 'is-filled' : ''}`}
                />
              ))}
            </div>

            <div className="app-lock-keypad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  className="app-lock-key"
                  onClick={() => handleKey(digit)}
                  disabled={submitting}
                >
                  {digit}
                </button>
              ))}
              <button
                type="button"
                className="app-lock-key is-action"
                onClick={() => setUseTextInput(true)}
                title="Use keyboard"
              >
                <KeyRound size={20} />
              </button>
              <button
                type="button"
                className="app-lock-key"
                onClick={() => handleKey('0')}
                disabled={submitting}
              >
                0
              </button>
              <button
                type="button"
                className="app-lock-key is-action"
                onClick={handleBackspace}
                disabled={submitting || pin.length === 0}
                title="Backspace"
              >
                <Delete size={20} />
              </button>
            </div>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void verifyPasskey(pin);
            }}
            style={{ width: '100%' }}
          >
            <input
              type="password"
              className="app-lock-text-input"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Enter passkey"
              autoFocus
              disabled={submitting}
            />
            <button
              type="submit"
              className="app-lock-submit-btn"
              disabled={submitting || pin.length < 4}
            >
              {submitting ? <Loader2 size={18} className="animate-spin" /> : 'Unlock App'}
            </button>
            <button
              type="button"
              className="app-lock-alt-toggle"
              onClick={() => {
                setUseTextInput(false);
                setPin('');
              }}
            >
              Use PIN keypad instead
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
