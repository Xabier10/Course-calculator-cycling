# Calculadora de rutas en bici

App web instalable (PWA) que estima cuánto tardarías en completar una ruta, a partir de su archivo GPX y de tus parámetros: peso, CdA, Crr y potencia.

- **Relieve.** La ruta en 3D, que se gira con el dedo. El botón **2D** la muestra desde arriba, con el norte arriba. La altura está exagerada para que se distingan los puertos.
- **Recorrido.** Un deslizador lleva el punto por la ruta y da la velocidad y el tiempo de paso.
- **Parámetros.** El tiempo cambia al moverlos y se ve cuánto ahorra una pequeña mejora.
- **Cartel de puerto.** Al tocar un puerto, su tiempo y la pendiente kilómetro a kilómetro.

- **Analizar entreno.** Con el GPX de una actividad ya hecha, estima la potencia media total y la de cada puerto a partir del peso, el CdA y el Crr. Si el archivo trae datos de potenciómetro, muestra también su media para comparar.

Todo se calcula en el dispositivo: ni la ruta ni tus datos se envían a ningún sitio. Se guardan en el navegador la última ruta y el último entrenamiento (sin coordenadas ni fechas, solo la forma en metros y los segundos desde la salida) y los parámetros.

## Usarla

1. En strava.com, desde el navegador, abre la ruta y pulsa **Exportar GPX**.
2. En la app, **Abrir archivo GPX**.
3. Ajusta los parámetros con los deslizadores o escribiendo el valor.

Para instalarla en el iPhone: Safari → Compartir → **Añadir a pantalla de inicio**. Después funciona sin cobertura.

## Cómo calcula

- **Fuerzas.** `physics.js` es el módulo de la [calculadora de ciclismo](https://github.com/Xabier10/calculadora-ciclismo), con las mismas fórmulas y otra lista de cubiertas: rodadura, gravedad, aire y densidad según la altitud.
- **Perfil.** La ruta se divide en pasos de 20 m y la altitud se suaviza (±60 m, dos pasadas) para que el ruido del GPS no invente rampas. El desnivel ignora oscilaciones de menos de 3 m, así que puede no coincidir con el de Strava.
- **Tiempo.** Se simula la ruta cada 0,5 s con inercia: `m · dv/dt = P_rueda / v − fuerzas`. Así un repecho se empieza con la velocidad que traes. En llano y en puertos largos da lo mismo que la calculadora (hay tests).
- **Bajadas.** La velocidad se limita a «Máxima bajando» (60 km/h de entrada).
- **Puertos.** Subidas de al menos 80 m de desnivel y 3 % de media; un descanso corto no las parte.

- **Potencia de un entreno.** Lo mismo al revés: con la velocidad real se suma, en bloques de 60 m, la energía de rodadura, subida, aire y cambios de velocidad. Los bloques negativos (frenar, dejarse caer) cuentan como 0 W y su tiempo entra en la media; las paradas se descartan. Comparado con el potenciómetro en 11 salidas reales, el error medio es del 7 %. Un GPS muy ruidoso la infla.
- **Potencia constante equivalente.** La que da ese mismo tiempo en «Planear ruta». En montaña es más alta que la media real, porque supone pedalear también en las bajadas.
- **Peso.** Cuenta todo lo que se mueve: ciclista, bici, ropa, casco y bidones. En los puertos es lo que más pesa en el resultado.

No cuenta viento, paradas, tráfico, curvas ni ir a rueda, y supone la misma potencia durante toda la ruta.

## Desarrollo

Sin dependencias ni compilación. `route.js` lee el GPX y simula la ruta, `relief.js` dibuja el relieve y `app.js` lleva la interfaz. Las tipografías (Outfit y Barlow Condensed, licencia OFL) están en `fonts/` para que funcione sin cobertura.

```bash
node --test          # cálculo y lectura de GPX
npm run test:e2e     # navegador real (necesita Playwright)
```

Si se añade un archivo a la app, hay que listarlo en `ASSETS` de `sw.js`.
