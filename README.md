# Aurora — navegador Chromium con estética Safari

Navegador de escritorio para Windows construido sobre Electron (motor Chromium), con la interfaz inspirada en Safari de macOS: barra unificada translúcida, pestañas con separadores, barra de direcciones centrada que muestra solo el dominio, y controles de ventana estilo "semáforo".

## Funciones

- **Pantalla de bienvenida** en la primera ejecución.
- **Menú principal (⋯)** con lo esencial: pestañas y ventanas nuevas, zoom, buscar en página, descargas y configuración.
- **Ventana privada** (Ctrl+Mayús+N): sesión efímera separada, sin historial y con distintivo morado.
- **Centro de configuración**: motor de búsqueda (DuckDuckGo/Google/Bing), bloqueo de rastreadores, y borrado de historial, cookies y caché.
- **Descargas** (Ctrl+J): página con progreso en vivo, abrir, mostrar en carpeta y cancelar.
- **Página de inicio personalizable**: favoritos editables, visitados frecuentemente, informe de privacidad y lista de lectura; fondos integrados o imagen propia. Se configura con el botón de ajustes (abajo a la derecha), como en Safari.
- **Lista de lectura**: guarda páginas con Ctrl+Mayús+D o el menú contextual y ábrelas desde la barra lateral (Ctrl+Mayús+L).
- **Bloqueo de rastreadores**: corta las peticiones a dominios de rastreo conocidos y lo refleja en el informe de privacidad.
- **Pestañas dinámicas**: una sola pestaña ocupa toda la barra; con más, se reparten el ancho con separadores estilo Safari. Indicador de audio con silencio por pestaña.
- **Menús contextuales** en páginas, enlaces, imágenes, selección y pestañas.
- **Buscar en la página** (Ctrl+F), zoom, reabrir pestañas cerradas, modo oscuro automático.

## Requisitos

- Windows 10/11 (el efecto acrílico translúcido requiere Windows 11; en Windows 10 funciona igual pero con fondo sólido)
- Node.js 18 o superior

## Instalación y ejecución

```bash
npm install
npm start
```

También puedes hacer doble clic en `ejecutar.bat`.

## Empaquetar un instalador (.exe)

```bash
npm run dist
```

El instalador queda en la carpeta `dist/`.

## Atajos de teclado

| Atajo | Acción |
|---|---|
| Ctrl + T | Nueva pestaña |
| Ctrl + N | Nueva ventana |
| Ctrl + Mayús + N | Nueva ventana privada |
| Ctrl + J | Descargas |
| Ctrl + W | Cerrar pestaña |
| Ctrl + Mayús + T | Reabrir pestaña cerrada |
| Ctrl + Tab / Ctrl + Mayús + Tab | Pestaña siguiente / anterior |
| Ctrl + 1…8, Ctrl + 9 | Ir a la pestaña N / a la última |
| Ctrl + L | Enfocar la barra de direcciones |
| Ctrl + R | Recargar |
| Ctrl + F | Buscar en la página |
| Ctrl + Mayús + D | Añadir a la lista de lectura |
| Ctrl + Mayús + L | Mostrar/ocultar la lista de lectura |
| Ctrl + "+" / Ctrl + "-" / Ctrl + 0 | Zoom |
| Clic central en pestaña | Cerrar pestaña |
| Clic derecho en pestaña | Menú de la pestaña |

## Estructura

```
main.js            Proceso principal: ventana, pestañas, lista de lectura,
                   historial, bloqueo de rastreadores, menús, atajos, IPC
preload.js         Puente seguro (contextBridge) entre el toolbar y el principal
tab-preload.js     API de personalización, solo para la página de inicio
ui/index.html      Barra unificada, barra lateral y buscar en página
ui/style.css       Estilos: acrílico, píldoras, semáforos, sidebar
ui/renderer.js     Lógica de la interfaz
ui/startpage.html  Página de inicio estilo Safari (autónoma)
```

## Cómo funciona

Cada pestaña es un `WebContentsView` (una instancia real de Chromium) que el
proceso principal posiciona debajo del toolbar (y a la derecha de la barra
lateral cuando está abierta). La UI del navegador es una página HTML aparte
que se comunica con el proceso principal por IPC. La ventana usa
`backgroundMaterial: 'acrylic'` para que Windows 11 pinte el desenfoque detrás
del toolbar, igual que la vibrancy de Safari. Los datos (favoritos, lista de
lectura, historial, ajustes) se guardan en un JSON dentro de `userData`.

## Ideas para seguir

- Sugerencias del historial en la barra de direcciones
- Vista de "Mostrar todas las pestañas" (cuadrícula, como Safari)
- Grupos de pestañas en la barra lateral
- Gestor de descargas con progreso en el toolbar
- Perfiles (sesiones separadas con `session.fromPartition`)
