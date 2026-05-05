function title(t: string) {
  return `🛠️ *${t}*\n\n`;
}

function footer() {
  return `\n\nSi querés, también te sigo guiando paso a paso.`;
}

export function soporteSinInternet() {
  return (
    title("Conecta pero no da internet") +
    `Probá esto en orden:\n\n` +
    `1. *Desconectá y reconectá* la app.\n` +
    `2. Activá *modo avión* unos *10 segundos* y desactivalo.\n` +
    `3. Apagá y prendé los *datos móviles*.\n` +
    `4. Probá cambiar entre *Wi-Fi* y *datos* para ver si hay diferencia.\n` +
    `5. Si usás *HTTP Custom*, borrá primero la *caché* de la app.\n` +
    `6. Si sigue igual, borrá los *datos* de la app y volvé a cargar el servidor/config.\n` +
    `7. Revisá si la *config* sigue vigente y si el *DNS* está bien.\n` +
    `8. Cerrá la app por completo y abrila de nuevo.\n` +
    `9. Reiniciá el celular si el túnel quedó colgado.\n` +
    `10. Probá otra zona o red, porque a veces el problema es de señal o saturación.` +
    footer()
  );
}

export function soporteSeDesconecta() {
  return (
    title("Se desconecta a cada rato") +
    `Revisá estos puntos:\n\n` +
    `1. Mirá tu *señal* en ese lugar. Si está baja, el servicio puede cortar.\n` +
    `2. Probá moverte de *zona* o acercarte a una mejor cobertura.\n` +
    `3. Revisá si no superaste el *límite de dispositivos* de tu cuenta.\n` +
    `4. Revisá la *fecha de expiración* de tu servicio.\n` +
    `5. Cerrá y abrí de nuevo la app.\n` +
    `6. Activá modo avión *10 segundos* y volvé a probar.\n` +
    `7. Apagá y prendé los datos móviles.\n` +
    `8. Si usás HTTP Custom, probá borrar *caché*.\n` +
    `9. Si el problema sigue, borrá *datos* y volvé a cargar la config.\n` +
    `10. Reiniciá el celular para limpiar la red y el túnel.` +
    footer()
  );
}

export function soporteLogin() {
  return (
    title("Usuario incorrecto o no conecta") +
    `Probá esto:\n\n` +
    `1. Revisá bien tu *usuario* y *contraseña*.\n` +
    `2. Confirmá que tu cuenta no esté *vencida*.\n` +
    `3. Usá */info* para ver el estado de tu cuenta.\n` +
    `4. Revisá que estés usando la *config correcta*.\n` +
    `5. Cerrá y abrí la app otra vez.\n` +
    `6. Si sigue igual, comunicate con el *jefe/soporte principal* para revisar la cuenta.` +
    footer()
  );
}

export function soporteLento() {
  return (
    title("Anda lento") +
    `Probá esto en este orden:\n\n` +
    `1. Desconectá y reconectá la app.\n` +
    `2. Borrá la *caché* de la app.\n` +
    `3. Cerrá todas las apps abiertas del celular.\n` +
    `4. Volvé a intentar.\n` +
    `5. Cambiá entre *Wi-Fi* y *datos móviles*.\n` +
    `6. Probá *modo avión* unos segundos y sacalo.\n` +
    `7. Si sabés configurarlo, probá cambiar el *APN* o revisar el *DNS*.\n` +
    `8. Si sigue igual, actualizá la app.\n` +
    `9. Reiniciá el teléfono si continúa lento.\n` +
    `10. Tené en cuenta que algunas zonas, horarios o señales saturadas pueden bajar el rendimiento.` +
    footer()
  );
}

export function soporteConfig() {
  return (
    title("Problema de configuración") +
    `Revisá esto:\n\n` +
    `1. Que el *payload* esté bien escrito.\n` +
    `2. Que el *host*, *SNI*, *proxy* o *DNS* estén correctos.\n` +
    `3. Que la config no esté *vieja o vencida*.\n` +
    `4. Si hace falta, volvé a *importar* el archivo.\n` +
    `5. Probá una config actualizada.\n` +
    `6. Si después de recargar sigue igual, borrá caché o datos de la app y volvé a cargar todo.` +
    footer()
  );
}

export function soporteApp() {
  return (
    title("Problema con la app") +
    `Probá esto:\n\n` +
    `1. Revisá que tengas la *APK correcta*.\n` +
    `2. Permití la instalación si Android la bloquea.\n` +
    `3. Borrá la *caché* de la app.\n` +
    `4. Si no alcanza, borrá los *datos*.\n` +
    `5. Probá *reinstalar* la app.\n` +
    `6. Verificá que Android no esté restringiendo *VPN*, *batería* o *datos en segundo plano*.\n` +
    `7. Si usás una versión vieja, actualizala.` +
    footer()
  );
}

export function soporteFreeFire() {
  return (
    title("Free Fire / juegos") +
    `Lo siento, el servicio VPS *no está dedicado a juegos*.\n\n` +
    `Igualmente tratamos de optimizarlo y mejorarlo para que tenga más capacidad y estabilidad.\n\n` +
    `Si querés probar igual:\n` +
    `1. Cerrá todas las apps del celular.\n` +
    `2. Reiniciá el equipo.\n` +
    `3. Probá otra zona con mejor señal.\n` +
    `4. Usá la app y config más actualizada.\n` +
    `5. Probá con otra red o APN.` +
    footer()
  );
}

export function soporteGeneral() {
  return (
    title("Soporte general") +
    `Contame bien qué problema tenés y te ayudo.\n\n` +
    `Podés decirme cosas como:\n` +
    `• “conecta pero no navega”\n` +
    `• “se desconecta”\n` +
    `• “anda lento”\n` +
    `• “usuario incorrecto”\n` +
    `• “la app no abre”\n\n` +
    `También podés usar:\n` +
    `• */datos*\n` +
    `• */apk*\n` +
    `• */reactivar*\n` +
    `• */info*`
  );
}
