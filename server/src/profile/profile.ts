import { db } from '../db/client.js';

export interface UserProfile {
  name: string;
  nickname: string;
  photo: string;
  role: string;
  bio: string;
  updatedAt?: string;
}

const PROFILE_KEY = 'user.profile';
let cachedProfile: UserProfile | null = null;

export async function getUserProfile(): Promise<UserProfile> {
  if (cachedProfile) return cachedProfile;
  try {
    const raw = await db.getSetting(PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      cachedProfile = {
        name: parsed.name?.trim() || 'Surya',
        nickname: parsed.nickname?.trim() || parsed.name?.trim() || 'Surya',
        photo: parsed.photo || '',
        role: parsed.role || 'Developer',
        bio: parsed.bio || '',
        updatedAt: parsed.updatedAt,
      };
      return cachedProfile;
    }
  } catch {}

  cachedProfile = {
    name: 'Surya',
    nickname: 'Surya',
    photo: '',
    role: 'Developer',
    bio: '',
  };
  return cachedProfile;
}

export async function setUserProfile(patch: Partial<UserProfile>): Promise<UserProfile> {
  const current = await getUserProfile();
  const next: UserProfile = {
    name: patch.name !== undefined && patch.name.trim() ? patch.name.trim() : current.name,
    nickname: patch.nickname !== undefined && patch.nickname.trim() ? patch.nickname.trim() : (patch.name?.trim() || current.nickname),
    photo: patch.photo !== undefined ? patch.photo : current.photo,
    role: patch.role !== undefined ? patch.role.trim() : current.role,
    bio: patch.bio !== undefined ? patch.bio.trim() : current.bio,
    updatedAt: new Date().toISOString(),
  };
  cachedProfile = next;
  await db.setSetting(PROFILE_KEY, JSON.stringify(next));
  return next;
}
