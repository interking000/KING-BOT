import type { IAIntent, IAIntentRule } from "./base.js";
import { hybridScore, normalizeText, similarity } from "./cliente.js";

const RULES: IAIntentRule[] = [
  {
    intent: "soporte_sin_internet",
    keywords: [
      "conecta pero no navega",
      "conecta pero no da internet",
      "conecta pero no anda",
      "conecta pero no abre",
      "conecta pero no carga",
      "conecta y no funciona",
      "conecta y no navega",
      "esta conectado pero no carga",
      "esta conectado pero no navega",
      "esta conectado pero no abre",
      "no tira internet",
      "no tengo internet",
      "sin internet",
      "no navega",
      "no abre paginas",
      "no abre pagina",
      "no abre nada",
      "no carga nada",
      "no me abre nada",
      "no me da internet",
      "se conecta pero no da internet",
      "la app conecta pero no navega",
      "agarra pero no navega",
    ],
    weight: 7,
    topic: "soporte",
  },
  {
    intent: "soporte_login",
    keywords: [
      "no puedo entrar",
      "no puedo ingresar",
      "no puedo iniciar",
      "no puedo iniciar sesion",
      "no me anda el usuario",
      "no entra mi cuenta",
      "no me deja entrar",
      "me rechaza la clave",
      "me rechaza la contraseña",
      "clave incorrecta",
      "contraseña incorrecta",
      "usuario incorrecto",
      "usuario invalido",
      "usuario inválido",
      "password incorrecto",
      "no conecta con mi usuario",
      "no me acepta la clave",
      "no me acepta el usuario",
      "dice usuario incorrecto",
      "dice clave incorrecta",
    ],
    weight: 7,
    topic: "soporte",
  },
  {
    intent: "soporte_lento",
    keywords: [
      "esta lento",
      "está lento",
      "anda lento",
      "muy lento",
      "internet lento",
      "va lento",
      "anda muy lento",
      "esta muy lento",
      "se corta",
      "se cae",
      "se desconecta",
      "se desconecta solo",
      "se sale",
      "se apaga",
      "se traba",
      "se frena",
      "lag",
      "mucho lag",
      "anda mal",
      "anda inestable",
      "anda intermitente",
    ],
    weight: 6,
    topic: "soporte",
  },
  {
    intent: "soporte_config",
    keywords: [
      "config",
      "configuracion",
      "configuración",
      "payload",
      "dns",
      "host",
      "proxy",
      "sni",
      "tunel",
      "tunnel",
      "servidor",
      "cargar servidor",
      "cargar config",
      "importar config",
      "importar servidor",
      "actualizar config",
      "actualizar servidor",
      "recargar servidor",
      "apn",
      "cambiar apn",
    ],
    weight: 5,
    topic: "soporte",
  },
  {
    intent: "soporte_app",
    keywords: [
      "http custom",
      "la app",
      "la aplicacion",
      "la aplicación",
      "la apk",
      "apk no instala",
      "no instala",
      "no se instala",
      "la app no abre",
      "no abre la app",
      "se cierra la app",
      "se sale la app",
      "actualizar la app",
      "actualizar app",
      "borrar cache",
      "borrar caché",
      "borrar datos",
      "reinstalar la app",
      "instalar app",
    ],
    weight: 5,
    topic: "soporte",
  },
  {
    intent: "comprar",
    keywords: [
      "comprar",
      "quiero comprar",
      "compra",
      "adquirir",
      "quiero una cuenta",
      "quiero una linea",
      "quiero una línea",
      "quiero internet",
      "quiero servicio",
      "quiero activar",
      "quiero contratar",
      "me interesa comprar",
      "como compro",
      "cómo compro",
      "quiero un plan",
      "quiero acceder",
    ],
    weight: 6,
    topic: "ventas",
  },
  {
    intent: "planes",
    keywords: [
      "planes",
      "plan",
      "ver planes",
      "mostrar planes",
      "planes disponibles",
      "que planes tienen",
      "qué planes tienen",
      "que plan hay",
      "qué plan hay",
      "que opciones hay",
      "qué opciones hay",
      "que servicios tienen",
      "qué servicios tienen",
    ],
    weight: 5,
    topic: "ventas",
  },
  {
    intent: "precio",
    keywords: [
      "precio",
      "precios",
      "cuanto sale",
      "cuánto sale",
      "cuanto cuesta",
      "cuánto cuesta",
      "valor",
      "costos",
      "cuanto vale",
      "cuánto vale",
      "tarifa",
      "lista de precios",
      "cuanto esta",
      "cuánto está",
    ],
    weight: 5,
    topic: "ventas",
  },
  {
    intent: "apk",
    keywords: [
      "apk",
      "app",
      "aplicacion",
      "aplicación",
      "descargar apk",
      "descargar app",
      "bajar apk",
      "instalar app",
      "pasame la app",
      "pasame el apk",
      "mandame la app",
      "mandame el apk",
      "link de la app",
    ],
    weight: 5,
    topic: "app",
  },
  {
    intent: "datos",
    keywords: [
      "datos",
      "mis datos",
      "ver datos",
      "quiero mis datos",
      "datos de mi cuenta",
      "ver mis datos",
      "informacion de mi cuenta",
      "información de mi cuenta",
      "datos de acceso",
    ],
    weight: 5,
    topic: "cuenta",
  },
  {
    intent: "cuenta",
    keywords: [
      "mi cuenta",
      "mi usuario",
      "mi acceso",
      "mi linea",
      "mi línea",
      "mi servicio",
      "mi plan",
      "mi perfil",
      "mi suscripcion",
      "mi suscripción",
      "mi vencimiento",
    ],
    weight: 5,
    topic: "cuenta",
  },
  {
    intent: "estado",
    keywords: [
      "estado",
      "estado de cuenta",
      "esta activa",
      "está activa",
      "esta vencida",
      "está vencida",
      "vencimiento",
      "cuando vence",
      "cuándo vence",
      "fecha de vencimiento",
      "mi cuenta vence",
      "sigue activa",
      "esta habilitada",
      "está habilitada",
    ],
    weight: 5,
    topic: "cuenta",
  },
  {
    intent: "reactivar",
    keywords: [
      "reactivar",
      "reactivacion",
      "reactivación",
      "reactivar cuenta",
      "volver a activar",
      "activar otra vez",
      "habilitar de nuevo",
      "volver a conectarlo",
    ],
    weight: 6,
    topic: "cuenta",
  },
  {
    intent: "renovar",
    keywords: [
      "renovar",
      "renovacion",
      "renovación",
      "extender cuenta",
      "renovar cuenta",
      "extender servicio",
      "renovar servicio",
      "renovar plan",
      "ampliar dias",
      "ampliar días",
      "sumar dias",
      "sumar días",
    ],
    weight: 6,
    topic: "cuenta",
  },
  {
    intent: "pago",
    keywords: [
      "pago",
      "pagar",
      "pagos",
      "transferencia",
      "mercado pago",
      "mp",
      "comprobante",
      "como pago",
      "cómo pago",
      "medios de pago",
      "formas de pago",
      "quiero pagar",
      "te pague",
      "te pagué",
      "ya pague",
      "ya pagué",
    ],
    weight: 5,
    topic: "ventas",
  },
  {
    intent: "soporte_humano",
    keywords: [
      "hablar con soporte",
      "soporte humano",
      "hablar con una persona",
      "hablar con el dueño",
      "hablar con alguien",
      "quiero ayuda humana",
      "pasame con una persona",
      "pasame con el jefe",
      "quiero hablar con el jefe",
      "quiero hablar con inter king",
    ],
    weight: 5,
    topic: "soporte",
  },
  {
    intent: "soporte",
    keywords: [
      "soporte",
      "ayuda",
      "problema",
      "error",
      "no funciona",
      "no anda",
      "me ayudas",
      "me ayudas",
      "tengo un problema",
      "tengo un error",
      "ayudame",
      "ayúdame",
      "no me funciona",
    ],
    weight: 4,
    topic: "soporte",
  },
  {
    intent: "revendedor",
    keywords: [
      "revendedor",
      "quiero vender",
      "quiero ser revendedor",
      "reventa",
      "ser reseller",
      "quiero revender",
      "como ser revendedor",
      "cómo ser revendedor",
      "panel revendedor",
    ],
    weight: 5,
    topic: "roles",
  },
  {
    intent: "admin",
    keywords: [
      "admin",
      "panel admin",
      "comandos admin",
      "administrador",
      "panel administrador",
      "modo admin",
    ],
    weight: 5,
    topic: "roles",
  },
  {
    intent: "contacto",
    keywords: [
      "contacto",
      "numero",
      "número",
      "telefono",
      "teléfono",
      "whatsapp",
      "pasame el numero",
      "pasame el número",
      "numero del dueño",
      "numero del jefe",
      "contacto del dueño",
      "contacto del jefe",
    ],
    weight: 5,
    topic: "identidad",
  },
  {
    intent: "creador",
    keywords: [
      "quien te creo",
      "quién te creó",
      "quien hizo el bot",
      "quién hizo el bot",
      "quien te hizo",
      "quién te hizo",
      "quien es inter king",
      "quién es inter king",
      "quien te programo",
      "quién te programó",
    ],
    weight: 6,
    topic: "identidad",
  },
  {
    intent: "bot_info",
    keywords: [
      "quien sos",
      "quién sos",
      "que sos",
      "qué sos",
      "como funcionas",
      "cómo funcionas",
      "que haces",
      "qué haces",
      "para que servis",
      "para qué servís",
      "que podes hacer",
      "qué podés hacer",
    ],
    weight: 5,
    topic: "identidad",
  },
  {
    intent: "agradecimiento",
    keywords: [
      "gracias",
      "muchas gracias",
      "mil gracias",
      "te agradezco",
      "muy amable",
      "genial gracias",
      "ok gracias",
    ],
    weight: 4,
    topic: "social",
  },
  {
    intent: "despedida",
    keywords: [
      "chau",
      "adios",
      "adiós",
      "nos vemos",
      "hasta luego",
      "hasta mañana",
      "me voy",
      "nos hablamos",
    ],
    weight: 4,
    topic: "social",
  },
  {
    intent: "saludo",
    keywords: [
      "hola",
      "buenas",
      "buen dia",
      "buen día",
      "buenas tardes",
      "buenas noches",
      "que tal",
      "qué tal",
      "hola bro",
      "hola amigo",
      "buenass",
    ],
    weight: 4,
    topic: "social",
  },
];

const HIGH_PRIORITY: IAIntent[] = [
  "soporte_sin_internet",
  "soporte_login",
  "comprar",
  "reactivar",
  "renovar",
  "contacto",
  "creador",
];

function clamp01(n: number): number {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function bonusForQuestion(text: string, intent: IAIntent) {
  const q = normalizeText(text);
  if (!q.includes("?")) return 0;

  if (
    intent === "precio" ||
    intent === "planes" ||
    intent === "contacto" ||
    intent === "creador" ||
    intent === "estado" ||
    intent === "datos" ||
    intent === "bot_info"
  ) {
    return 2;
  }

  return 0;
}

function bonusForShortDirectMessage(text: string, intent: IAIntent) {
  const normalized = normalizeText(text);
  const words = normalized.split(" ").filter(Boolean).length;

  if (words > 4) return 0;

  if (
    intent === "apk" ||
    intent === "planes" ||
    intent === "precio" ||
    intent === "datos" ||
    intent === "soporte"
  ) {
    return 1;
  }

  return 0;
}

export function detectIntent(text: string): {
  intent: IAIntent;
  confidence: number;
  matchedKeywords: string[];
  topic?: string;
} {
  const normalized = normalizeText(text);

  let bestIntent: IAIntent = "desconocido";
  let bestScore = 0;
  let bestTopic = "";
  let matchedKeywords: string[] = [];

  for (const rule of RULES) {
    const hybrid = hybridScore(normalized, rule.keywords);
    const weight = Number(rule.weight || 1);

    let score = hybrid.score * weight;
    score += bonusForQuestion(normalized, rule.intent);
    score += bonusForShortDirectMessage(normalized, rule.intent);

    if (score > bestScore) {
      bestScore = score;
      bestIntent = rule.intent;
      bestTopic = rule.topic || "";
      matchedKeywords = hybrid.found;
    }
  }

  if (bestIntent === "desconocido" && normalized.length > 0) {
    for (const rule of RULES) {
      for (const keyword of rule.keywords) {
        const sim = similarity(normalized, keyword);

        if (sim >= 0.72) {
          bestIntent = rule.intent;
          bestScore = Math.max(bestScore, 2);
          bestTopic = rule.topic || "";
          matchedKeywords = [keyword];
          break;
        }
      }

      if (bestIntent !== "desconocido") break;
    }
  }

  if (HIGH_PRIORITY.includes(bestIntent)) {
    bestScore += 2;
  }

  const confidence = clamp01(bestScore / 18);

  return {
    intent: bestIntent,
    confidence,
    matchedKeywords,
    topic: bestTopic || undefined,
  };
}
