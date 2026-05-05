export type IARole =
  | "admin"
  | "revendedor"
  | "cliente"
  | "guest";

export type IAIntent =
  | "saludo"
  | "despedida"
  | "agradecimiento"
  | "comprar"
  | "planes"
  | "precio"
  | "apk"
  | "datos"
  | "cuenta"
  | "estado"
  | "reactivar"
  | "renovar"
  | "soporte"
  | "soporte_login"
  | "soporte_sin_internet"
  | "soporte_lento"
  | "soporte_config"
  | "soporte_app"
  | "revendedor"
  | "admin"
  | "contacto"
  | "creador"
  | "bot_info"
  | "soporte_humano"
  | "pago"
  | "desconocido";

export type IAConfidence = number;

export type IAUrgency = "low" | "medium" | "high";

export type IAEmotion =
  | "neutral"
  | "confused"
  | "frustrated"
  | "angry";

export type IAHistoryItem = {
  intent: IAIntent;
  topic?: string;
  time: number;
};

export type IAMemory = {
  lastIntent?: IAIntent;
  lastRole?: IARole;
  lastTopic?: string;
  lastCommandSuggested?: string;
  lastResponseText?: string;
  turns?: number;
  frustration?: number;
  history?: IAHistoryItem[];
  createdAt?: number;
  updatedAt?: number;
};

export type IAEntities = {
  username?: string;
  phone?: string;
  command?: string;
  planDays?: number;
  amount?: number;
  deviceLimit?: number;
};

export type IADBAccountInfo = {
  username?: string;
  ownerJid?: string;
  createdByJid?: string;
  planDays?: number;
  deviceLimit?: number;
  dbStatus?: string;
  existsInDb?: boolean;
};

export type IADBPlanInfo = {
  id?: number;
  days?: number;
  priceBaseArs?: number;
  label?: string;
  active?: boolean;
};

export type IADBResellerInfo = {
  jid?: string;
  name?: string;
  active?: boolean;
  expiresAt?: number;
  creditsBank?: number;
  creditsUsed?: number;
  creditsAvailable?: number;
  usersSold?: number;
};

export type IADBInfo = {
  account?: IADBAccountInfo | null;
  plan?: IADBPlanInfo | null;
  reseller?: IADBResellerInfo | null;
};

export type IAContext = {
  userId: string;
  rawText: string;
  normalizedText: string;

  role: IARole;
  intent: IAIntent;
  confidence: IAConfidence;

  matchedKeywords: string[];
  memory: IAMemory;

  entities?: IAEntities;
  dbInfo?: IADBInfo;

  topic?: string;
  suggestedCommand?: string;

  urgency?: IAUrgency;
  emotion?: IAEmotion;
  tokens?: string[];

  createdAt?: number;
};

export type IAResponse = {
  text: string;
  intent: IAIntent;
  role: IARole;
  confidence: IAConfidence;
};

export type IAIntentRule = {
  intent: IAIntent;
  keywords: string[];
  weight?: number;
  topic?: string;
};
