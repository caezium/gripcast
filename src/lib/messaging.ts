export interface MessageTrack { name: string; lat: number; lon: number; timezone: string; }
export interface MorningTexts { enabled: boolean; time: string; weekdays: number[]; }
export interface MessagePreferences { track: MessageTrack; mornings: MorningTexts; }
export interface MessageAccount { preferences: MessagePreferences; paused: boolean; deleting: boolean; assignedNumber: string; }
export interface PendingSignup { id: string; token: string; code: string; assignedNumber: string; expiresAt: number; }
