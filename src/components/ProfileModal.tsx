import React, { useState, useRef } from 'react';
import { useOutline } from '../settingsStore';
import { User, Sparkles, Camera, X, Check, Tag, Briefcase, HeartHandshake, Trash2 } from 'lucide-react';
import { ShineBorder } from '../registry/magicui/shine-border';
import './ProfileModal.css';

export interface UserProfile {
  name: string;
  nickname: string;
  photo: string;
  role: string;
  bio: string;
  updatedAt?: string;
}

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (profile: UserProfile) => void;
  initialProfile: UserProfile;
}

export function ProfileModal({ isOpen, onClose, onSave, initialProfile }: ProfileModalProps) {
  /* The outline colours chosen in Settings → Appearance. */
  const outline = useOutline();
  const [name, setName] = useState(initialProfile.name || 'Surya');
  const [nickname, setNickname] = useState(initialProfile.nickname || initialProfile.name || 'Surya');
  const [photo, setPhoto] = useState(initialProfile.photo || '');
  const [role, setRole] = useState(initialProfile.role || 'Developer');
  const [bio, setBio] = useState(initialProfile.bio || '');
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        // Compress and resize image locally using an offscreen canvas
        const canvas = document.createElement('canvas');
        const maxDim = 256;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > maxDim) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          }
        } else {
          if (height > maxDim) {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          setPhoto(dataUrl);
        }
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const updated: UserProfile = {
      name: name.trim() || 'Surya',
      nickname: nickname.trim() || name.trim() || 'Surya',
      photo,
      role: role.trim() || 'Developer',
      bio: bio.trim(),
      updatedAt: new Date().toISOString(),
    };

    try {
      await fetch('/api/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated),
      });
      localStorage.setItem('sakhi.user.profile', JSON.stringify(updated));
      onSave(updated);
      setSavedSuccess(true);
      setTimeout(() => {
        setSavedSuccess(false);
        onClose();
      }, 1200);
    } catch (err) {
      console.error('Failed to save profile locally:', err);
      // Still apply locally
      onSave(updated);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const displayName = nickname.trim() || name.trim() || 'Friend';

  return (
    <div className="pm-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="pm-title">
      <div className="pm-card" onClick={(e) => e.stopPropagation()}>
        {/* Chat box outline gradient */}
        <ShineBorder
          className="pm-card-shine"
          shineColor={outline ?? ["#F9A8D4", "#FFFFFF", "#7DD3FC"]}
        style={outline ? undefined : { display: 'none' }}
          borderRadius={24}
          borderWidth={1.5}
          duration={9}
          glow={false}
        />

        {/* Header */}
        <div className="pm-header">
          <div className="pm-header-title">
            <User size={20} className="pm-header-icon" />
            <h2 id="pm-title">Your Profile</h2>
          </div>
          <button type="button" className="pm-close-btn" onClick={onClose} aria-label="Close profile">
            <X size={18} />
          </button>
        </div>

        <p className="pm-desc">
          Personalize your local identity. All profile data and photos stay 100% on your device.
        </p>

        <form onSubmit={handleSubmit} className="pm-form">
          {/* Avatar / Photo Section */}
          <div className="pm-avatar-row">
            <div className="pm-avatar-wrap">
              {photo ? (
                <img src={photo} alt={name} className="pm-avatar-img" />
              ) : (
                <div className="pm-avatar-fallback">
                  {displayName.charAt(0).toUpperCase()}
                </div>
              )}
              <button
                type="button"
                className="pm-avatar-edit-badge"
                onClick={() => fileInputRef.current?.click()}
                title="Change Photo"
                aria-label="Change Photo"
              >
                <Camera size={14} />
              </button>
            </div>

            <div className="pm-avatar-actions">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleFileChange}
                style={{ display: 'none' }}
              />
              <button
                type="button"
                className="pm-btn pm-btn--subtle"
                onClick={() => fileInputRef.current?.click()}
              >
                <Camera size={14} />
                <span>Upload Photo</span>
              </button>
              {photo ? (
                <button
                  type="button"
                  className="pm-btn pm-btn--danger-subtle"
                  onClick={() => setPhoto('')}
                >
                  <Trash2 size={13} />
                  <span>Remove</span>
                </button>
              ) : null}
              <span className="pm-avatar-hint">JPG, PNG, or WebP. Kept locally in SQLite.</span>
            </div>
          </div>

          {/* Form Fields */}
          <div className="pm-fields">
            {/* Preferred Nickname */}
            <div className="pm-field pm-field--highlight">
              <label htmlFor="pm-nickname">
                <Tag size={14} className="pm-field-icon" />
                <span>Preferred Nickname (What Sakhi Calls You)</span>
                <span className="pm-required-badge">Essential</span>
              </label>
              <input
                id="pm-nickname"
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="e.g. Vignesh, Surya, Mithr..."
                required
                maxLength={40}
              />
              <span className="pm-field-hint">
                Sakhi will address you by this name in all conversations, greetings, and answers.
              </span>
            </div>

            {/* Full Name */}
            <div className="pm-field">
              <label htmlFor="pm-name">
                <User size={14} />
                <span>Full Name</span>
              </label>
              <input
                id="pm-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your full name"
                maxLength={60}
              />
            </div>

            {/* Role / Focus */}
            <div className="pm-field">
              <label htmlFor="pm-role">
                <Briefcase size={14} />
                <span>Role / Focus</span>
              </label>
              <input
                id="pm-role"
                type="text"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="e.g. AI Engineer, Researcher, Student..."
                maxLength={60}
              />
            </div>
          </div>

          {/* Live Preview Box */}
          <div className="pm-preview-box">
            <div className="pm-preview-header">
              <HeartHandshake size={14} className="pm-field-icon" />
              <span>How Sakhi Greets You</span>
            </div>
            <div className="pm-preview-bubble">
              <Sparkles size={14} className="pm-preview-sparkle" />
              <p>
                “Hey <b>{displayName}</b>! Good to see you. How can I assist with your tech and study projects today?”
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="pm-footer">
            {savedSuccess ? (
              <span className="pm-success-msg">
                <Check size={16} /> Saved! Sakhi will now call you {displayName}.
              </span>
            ) : <span />}

            <div className="pm-footer-btns">
              <button type="button" className="pm-btn pm-btn--cancel" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="pm-btn pm-btn--primary" disabled={saving}>
                {saving ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
export default ProfileModal;
