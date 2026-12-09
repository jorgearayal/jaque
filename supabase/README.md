# Configurar la nube de Jaque (Supabase + Google)

Se hace una sola vez y toma unos 15 minutos. Chess Learning usa la misma cuenta.

## 1. Proyecto Supabase
1. En supabase.com → **New project** (nombre `jaque`, región São Paulo, plan Free).
2. **Project Settings → API**: copia el **Project URL** y la **publishable key** (anon). Esos dos valores van en `js/config.js` (Jaque) y en `jaque-link.js` (Chess Learning). **Nunca** uses la `service_role` / secret key en la app.

## 2. Base de datos
**SQL Editor → New query** → pega todo `schema.sql` → **Run**. Se puede volver a correr sin romper nada.

Revisa en **Database → Publications → supabase_realtime** que estén las tablas `games`, `challenges` y `friendships` (las agrega el script).

## 3. Login con Google
1. En console.cloud.google.com crea un proyecto (p. ej. `Jaque`).
2. **APIs y servicios → Pantalla de consentimiento de OAuth**: tipo *Externo*, nombre de la app `Jaque`, tu correo. Ámbitos: solo los básicos (email, profile). Luego **Publicar la app** (pasa de *Prueba* a *En producción*); con ámbitos básicos no necesita verificación y así tus amigos pueden entrar.
3. **Credenciales → Crear credenciales → ID de cliente de OAuth → Aplicación web**.
   - *URI de redireccionamiento autorizados*: `https://<tu-proyecto>.supabase.co/auth/v1/callback` (aparece en Supabase, en el paso siguiente).
4. Copia el **ID de cliente** y el **secreto**.
5. En Supabase: **Authentication → Sign In / Providers → Google** → activar → pega ID y secreto → Guardar.

## 4. Direcciones permitidas
**Authentication → URL Configuration**
- *Site URL*: `https://jorgearayal.github.io/jaque/`
- *Redirect URLs*: agrega `https://jorgearayal.github.io/jaque/**` y `https://jorgearayal.github.io/chess-learning/**`

## Qué queda en la nube
- Perfiles (usuario, ratings vs bot y online), amistades, desafíos y partidas.
- Las jugadas, el reloj y el rating online los controla el servidor (funciones `make_move`, `finish_game`, etc.). Nadie puede editar su rating directamente.
- Respaldo de Chess Learning en Storage (`chess-learning/<tu-id>/respaldo.json`, privado).

## Límites conocidos (Etapa 1)
- El servidor valida turno, orden y reloj, pero no la legalidad de cada jugada ni los mates (confía en los clientes). Suficiente entre amigos; para público abierto habría que validar en el servidor.
- No hay notificaciones push: los avisos de "tu turno" y de desafíos aparecen al abrir la app.
