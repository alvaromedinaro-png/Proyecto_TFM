# Diseño del frontal y experiencia de usuario — Planificador geoespacial de eclipses

Este documento diseña la pantalla principal del MVP a partir de lo que ya existe: el selector local de `app/`, los datos Gold de [Datos y preparación](02_datos_y_preparacion.md) y la decisión de [Machine Learning](03_machine_learning.md) de usar la climatología histórica como estimación, con su categoría y su intervalo.

**Mockup:** [`04_diseno_frontal_ux/mockup.html`](04_diseno_frontal_ux/mockup.html) es una maqueta estática en HTML con datos reales del eclipse solar total del **2 de agosto de 2027** (climatología 1997–2026). Se abre en el navegador sin servidor; con `?limpio` al final de la dirección se ocultan las anotaciones. Las imágenes de este documento son capturas de ese archivo.

## 1. Utilidad y valor del producto

**Usuario.** Aficionados a la astronomía, fotógrafos y grupos o asociaciones que preparan un viaje para ver un eclipse, normalmente con meses o años de antelación.

**Problema.** Para decidir adónde ir hay que cruzar mapas de visibilidad, circunstancias locales (fase, duración, hora, altura del astro) y meteorología histórica, que están en fuentes distintas y no se comparan entre sí. El riesgo principal de un viaje de eclipse es llegar a un lugar donde sí se ve, pero está nublado.

**Qué podrá decidir el usuario.** **A qué destino viajar** para un eclipse concreto y con qué expectativa realista de cielo despejado, sabiendo qué verá (totalidad o parcial, cuánto dura, a qué hora y a qué altura) y cuánta incertidumbre tiene esa estimación.

**Funcionalidades esenciales del MVP.**

| Funcionalidad | Valor para el usuario |
|---|---|
| Elegir un eclipse de los próximos tres años | Ver solo lo que se puede planificar ahora |
| Ranking de destinos con fase, duración, hora y probabilidad de cielo despejado | Comparar opciones en una sola vista en lugar de cruzar fuentes |
| Probabilidad histórica con **categoría** (baja / media / alta) y **rango al 95 %** | Saber cuánto fiarse de la cifra, no solo la cifra |
| Mapa regional coloreado por probabilidad | Ver de un vistazo qué zonas son más prometedoras y dónde están |
| Detalle del destino y exportación al calendario | Pasar de la comparación a la acción |
| **Panel del destino en directo:** pronóstico real cuando faltan 16 días o menos, y alojamientos cercanos con enlaces a Google Maps y Booking para las fechas del eclipse | Preparar el viaje sin salir de la app: dónde dormir, a qué distancia del punto de observación y qué tiempo se espera |

## 2. Flujo de usuario

El flujo principal tiene **tres pasos y ninguna pantalla intermedia**: todo ocurre en la misma página y cada selección actualiza el contenido de debajo.

```mermaid
flowchart LR
    A[Abre la app<br/>sin registro] --> B[Elige un eclipse<br/>por fecha y tipo]
    B --> C[Ve el ranking de destinos<br/>y el mapa de la región]
    C -->|opcional| D[Filtra por país o<br/>cambia el orden]
    D --> C
    C --> E[Selecciona un destino<br/>en la lista o en el mapa]
    E --> F[Lee el detalle:<br/>probabilidad, rango, días cercanos, hora local]
    F --> H[Elige el destino:<br/>pronóstico y alojamientos<br/>consultados en directo]
    H --> I[Abre Google Maps o Booking<br/>con las fechas del eclipse]
    F --> G[Añade el eclipse al calendario<br/>o compara con otro destino]
    F -->|cambia de opinión| C
```

| Paso | Qué introduce o selecciona | Qué recibe |
|---|---|---|
| 1. Acceso | Nada: abre `app/index.html` | El catálogo de eclipses de la ventana [hoy, hoy + 3 años) con su estado |
| 2. Elegir eclipse | Tipo (solar o lunar) y fecha | Título, estado de los datos, días que faltan y cuándo habrá pronóstico real |
| 3. Comparar | Opcionalmente, país y criterio de orden | Ranking de destinos y mapa con los mismos números |
| 4. Elegir destino | Un clic en una fila o en un punto del mapa | Detalle con la probabilidad explicada en lenguaje natural, el rango y los días cercanos |
| 5. Preparar el viaje | «Elegir como destino» | Panel con el pronóstico (si faltan 16 días o menos; si no, cuándo estará disponible) y los alojamientos cercanos en un mapa, cada uno con enlaces a Google Maps y Booking para las fechas elegidas (por defecto, las dos noches del eclipse); con el servidor local, disponibilidad, precio y fotos |
| 6. Después | «Añadir al calendario» | Un archivo `.ics` con la hora local del máximo en ese destino |

Se ha descartado a propósito un formulario inicial («¿desde dónde viajas?», «¿qué presupuesto tienes?»): obliga a responder antes de ver ningún resultado, y el MVP no dispone de datos de transporte para aprovecharlas. Los precios dependen de las fechas y de cada alojamiento, así que se consultan en los buscadores desde el panel del destino.

## 3. Diseño del frontal

### Pantalla principal (escritorio)

![Mockup de la pantalla principal del MVP en escritorio](04_diseno_frontal_ux/mockup_escritorio.png)

Los números en ámbar señalan las decisiones que se justifican en «Experiencia de usuario»:

1. **Selector** de tipo, eclipse y país, con un control de **orden** (recomendado, cielo despejado o duración).
2. **Estado del evento:** datos preparados, días que faltan y desde cuándo habrá pronóstico real.
3. **Ranking «Dónde ir»:** una fila por destino con fase, duración, hora local y UTC, altura del Sol, probabilidad de cielo despejado con su rango y lluvia.
4. **Mapa regional** con los destinos numerados como en el ranking y coloreados por categoría de cielo despejado.
5. **Detalle del destino** seleccionado: la cifra principal expresada como «28 de 30 años», los datos del eclipse y los días cercanos.
6. **Acciones:** añadir al calendario, comparar y descargar el resumen.
7. **Resultados inciertos:** zonas pendientes y significado de cada estado y de las cifras extremas.
8. **Alojamiento y precio.** En el mockup era un hueco reservado; ya está implementado como panel del destino (ver más abajo).

### Pantalla en el móvil

<img src="04_diseno_frontal_ux/mockup_movil.png" alt="Mockup de la pantalla principal en un móvil" width="320">

En el móvil el contenido pasa a una columna, en este orden: selector, estado, mapa, ranking y detalle. Cada fila del ranking se convierte en una tarjeta compacta que mantiene la misma información.

### Punto de partida: la aplicación actual

![Captura de la aplicación actual](04_diseno_frontal_ux/app_actual.png)

Esta captura es la aplicación de partida, antes del mockup. La siguiente muestra la aplicación actual en modo noche, filtrada por España para el eclipse del 2 de agosto de 2027. Se ven la cuenta atrás y la fecha del pronóstico real, el mapa encuadrado en el país con los puntos coloreados por categoría de cielo despejado, el orden «Recomendado» y las zonas en totalidad calculadas a partir de GeoNames, con la hora local, el rango al 95 % de cada probabilidad y las acciones de cada tarjeta:

![Aplicación actual en modo noche con las zonas de España en totalidad](04_diseno_frontal_ux/app_noche_espana.png)

La aplicación de partida cubría el selector, el mapa y las tarjetas por ubicación. El mockup corrige cuatro problemas detectados al usarla, y los cuatro ya están resueltos en la aplicación:

- **Orden de los destinos.** Se ordenaban solo por disco solar oculto: en el eclipse del 6 de febrero de 2027, Vitoria (Brasil), con un 10 % de cielo despejado, aparecía tercera. Ahora el orden por defecto es «Recomendado», y la ocultación sigue disponible en «Ordenar por».
- **Mapa del mundo entero.** La zona útil ocupaba una pequeña parte del mapa. Ahora el mapa usa teselas, se encuadra en el país elegido y colorea cada punto por su categoría.
- **Comparación.** Las tarjetas grandes muestran tres destinos a la vez, así que comparar obligaba a desplazarse. Ahora se pueden reunir hasta tres zonas en una tabla (ver «Comparar zonas»).
- **Hora e incertidumbre.** Los horarios solo estaban en UTC y la probabilidad no llevaba su rango. Ahora cada tarjeta muestra la hora local y el rango al 95 %.

### Comparar zonas

«Comparar con otras zonas», en cada tarjeta y en la ficha del mapa, reúne hasta tres zonas del mismo eclipse en una tabla con una columna por zona. El mejor valor de cada fila se resalta y se escribe («Mejor»); la duración solo se resalta entre zonas de la misma fase. En el ejemplo, Málaga tiene la totalidad más corta de las tres, pero el cielo despejado más habitual:

![Comparación de Málaga, Ceuta y Tarifa para el eclipse del 2 de agosto de 2027](04_diseno_frontal_ux/comparacion.png)

### Panel del destino: pronóstico y alojamiento en directo

Al pulsar «Elegir como destino» en una tarjeta, o un punto del mapa, se abre debajo de la lista un panel con dos bloques que se consultan en ese momento:

![Panel del destino con el mapa de alojamientos de Málaga](04_diseno_frontal_ux/panel_destino.png)

La captura muestra el panel de Málaga con la app abierta desde el servidor local (`abrir_planificador.bat` o `python src/app_server.py`) y una clave de RapidAPI configurada: el formulario de fechas y personas, los enlaces a Google Hoteles y Booking con esas fechas, el mapa de alojamientos y la disponibilidad con el precio por noche y el total de la estancia. **Los precios solo aparecen en ese modo.** En la versión publicada en GitHub Pages, o al abrir `app/index.html` como archivo, el panel muestra lo mismo salvo el bloque de disponibilidad y precio: en su lugar explica que requiere el servidor local y deja los enlaces a Booking y Google Hoteles con las fechas elegidas. El motivo es técnico: Xotelo no admite peticiones desde otras páginas web y la clave de RapidAPI no puede ir dentro de una página pública.

- **Tiempo previsto.** Si faltan más de 16 días, indica la fecha a partir de la cual habrá pronóstico y recuerda la climatología del lugar. Dentro del horizonte consulta [Open-Meteo](https://open-meteo.com/) y muestra la nubosidad, la probabilidad de lluvia y la temperatura a la hora del máximo, la evolución de las nubes tres horas antes y después, y la fiabilidad según los días que faltan. Cielo despejado usa el mismo umbral que la climatología (nubosidad ≤20 %).
- **Dónde alojarse.** Busca en [OpenStreetMap](https://www.openstreetmap.org/) hoteles, hostales, apartamentos, casas rurales y campings a menos de 8 km, o de 25 km si cerca apenas hay (zonas rurales, habituales en las franjas de los eclipses). Los muestra en un mapa con el punto de observación y en una lista con tipo, estrellas, distancia y web. Cada alojamiento enlaza a Google Maps (ubicación, fotos, opiniones y precios) y a Booking con las fechas ya rellenadas: por defecto, la noche anterior y la del eclipse.

Por qué así y no con una API de Google o un asistente con IA:

- **Precio por noche dentro de la app, con un servidor local.** Las APIs oficiales de precios exigen un acuerdo comercial, y la de Google Places, una clave de pago que quedaría expuesta en una página estática. Por eso `src/app_server.py` consulta [Xotelo](https://xotelo.com/), que reúne las tarifas de Booking, Agoda y otras agencias a partir de TripAdvisor: muestra la tarifa más baja por habitación y noche de los alojamientos cercanos, con el total de la estancia, ordenadas de menor a mayor, y las marca en el mapa. La clave gratuita que necesita para localizar el destino se guarda en el servidor, no en la página. Sin servidor o sin clave quedan los enlaces a Google Maps y Booking, que llevan al precio real con las fechas ya puestas.
- **Fechas y personas elegidas por el usuario.** Encima del mapa, un formulario con entrada, salida, adultos y habitaciones. Viene relleno con la noche anterior y la del eclipse para 2 adultos, que es lo que necesita la mayoría, y al cambiarlo se vuelven a consultar los precios y se rehacen los enlaces de Booking con los mismos datos. Las personas se conservan al cambiar de destino.
- **Disponibilidad orientativa.** Cada alojamiento consultado aparece como «Disponible» (alguna agencia ofrece habitación para esas fechas y personas) o en la línea «Sin oferta para esas fechas». La app no promete más de lo que sabe: sin un acuerdo con Booking o Expedia no puede distinguir un hotel completo de uno que aún no ha abierto esas fechas, y lo explica bajo la lista. La reserva se confirma en la agencia.
- **Disponibilidad y fotos al elegir un alojamiento.** Al pulsar cualquier alojamiento del mapa, con el servidor local, su ventana indica si está disponible para las fechas y personas elegidas, con el precio por noche y el total; el servidor local lo busca en TripAdvisor por nombre y a menos de 300 m. Las fotos son solo del propio alojamiento: la de TripAdvisor, la etiquetada en OpenStreetMap o las de Wikimedia Commons cuyo título lo cita. Una primera versión mostraba fotos del entorno y no ayudaban a decidir, así que se quitaron. Se descartó buscar en Google Imágenes desde la app: su API exige clave de pago y extraer los resultados de la página incumple sus condiciones. En su lugar hay un enlace con la búsqueda hecha. Google Maps se enlaza solo para la ubicación de cada alojamiento, porque sus enlaces no admiten fechas. Para buscar en Google con las fechas elegidas, el panel enlaza a Google Hoteles con la estancia escrita en la búsqueda («hoteles en Málaga del 1 de agosto de 2027 al 3 de agosto de 2027»), que es lo único que interpreta: el número de personas se ajusta allí.
- **Los alojamientos son datos estructurados y geográficos.** «Qué hay a menos de 8 km» se resuelve con una consulta espacial; un RAG o un modelo de lenguaje añadiría coste y el riesgo de inventar alojamientos sin mejorar la decisión.
- **Solo esto se consulta en directo.** La climatología necesita 30 años de datos horarios por lugar y alimenta el experimento de ML, así que sigue preparada en el pipeline con su trazabilidad. Los alojamientos y el pronóstico cambian con el tiempo y son consultas pequeñas.

### Guía de tipos de eclipse

Desde la cabecera y desde el título de cada eclipse («¿Qué es un eclipse solar total?») se abre [`app/eclipses.html`](../../app/eclipses.html), una página que explica cada tipo con esquemas propios de la umbra y la penumbra y fotos de Wikimedia Commons guardadas en la app, con su autor y licencia:

![Guía de tipos de eclipse](04_diseno_frontal_ux/guia_tipos_eclipse.png)

## 4. Experiencia de usuario

### Claridad de la información

- **La decisión primero.** El bloque principal se titula «Dónde ir» y responde a la pregunta del usuario. La geometría del eclipse, los datos meteorológicos secundarios y las notas metodológicas quedan en segundo plano.
- **Climatología, no pronóstico.** Cada porcentaje se presenta como lo habitual en ese lugar y época. Las cifras se titulan «Años con cielo despejado» y «Años con lluvia». Debajo aparece «Lo habitual en este lugar y época: en cuántos de los últimos 30 años estuvo despejado o llovió a esa hora. No es el pronóstico del día del eclipse». La lista de zonas dice «despejado el 47 % de los años». El pronóstico real solo aparece en el panel del destino y con su propia etiqueta.
- **Recuentos en vez de porcentajes sueltos (5).** «En 28 de los últimos 30 años hubo cielo despejado a la hora del eclipse» es más fácil de entender que «93 %» y deja claro de dónde sale la cifra. El porcentaje sigue visible para comparar filas.
- **Hora local y UTC (3, 5).** Al viajero le importa la hora del lugar («13:02 en Al-Mansurah»). La UTC se mantiene para coordinar grupos en varios países y para la fotografía.
- **Orden «Recomendado» explicado en una línea (1, 3).** Primero van las zonas con totalidad o anularidad y, dentro de cada fase, el mejor equilibrio entre cielo despejado, altura del Sol y duración. Es la puntuación del Gold (`rank` y `score` de `location_ranking.csv`), en la que la meteorología pesa un 55 % en los solares y un 65 % en los lunares. La validación del ranking completo ([Machine Learning](03_machine_learning.md#ranking-completo-tiempo-y-geometría-juntos)) respalda este orden: entre dos destinos de la misma fase elige el que estuvo despejado un 73 % de las veces, frente a un 57 % con la geometría sola. El usuario puede cambiar a «Cielo despejado» o «Duración» si su prioridad es otra.

### Gráficos y controles elegidos

| Elemento | Por qué así | Alternativa descartada |
|---|---|---|
| **Barra de rango** en cada fila: punto = probabilidad, tramo = intervalo al 95 % | Compara a la vez valor e incertidumbre de nueve destinos en poco espacio | Diagrama de cajas o de violín: exige saber estadística |
| **Categoría** baja / media / alta junto a la cifra | Es la salida del experimento de ML y permite una lectura rápida | Semáforo rojo/verde: sugiere que «alta» garantiza buen tiempo |
| **Mapa regional** numerado como el ranking | Une lista y geografía sin leyendas extra; centra la vista en la zona del eclipse | Mapamundi fijo, como en la app actual |
| **Barras de los días cercanos** (−2 a +2) | Muestra si el día del eclipse es representativo o un mal día aislado | Serie de los 30 años: mucho detalle para una decisión de viaje |
| **Control segmentado** para el orden | Las tres opciones quedan visibles sin abrir un menú | Ordenar pulsando la cabecera de la tabla: no se descubre en el móvil |
| **Desplegables** para tipo, eclipse y país | Hay pocas opciones y son conocidos; ya funcionan en la app | Calendario: solo hay 14 fechas posibles |

Colores: el mismo verde azulado de la app para «alta», ámbar para «media» y gris para «baja». No se usa rojo: una probabilidad baja de cielo despejado no es un error. Cada color va acompañado de texto (la categoría escrita), así que la información no depende solo del color.

### Errores y resultados inciertos

La incertidumbre es parte del resultado y se muestra donde aparece la cifra, no en una nota al final:

- **Rango al 95 % en cada probabilidad (3, 5).** Es el intervalo de Wilson ya calculado en el Gold (`clear_lower95`, `clear_upper95`). Con 30 años, un 93 % puede estar entre el 79 % y el 98 %.
- **Cifras extremas (7).** Un 0 % no significa imposible: Saná no tuvo cielo despejado en 30 años, pero su rango llega al 11 %. Lo mismo vale para el 100 % de La Valeta (rango 89–100 %).
- **Cautela con la categoría media (7).** En la validación del experimento de ML, lo observado superó a lo previsto en unos 9 puntos en ese tramo, y el producto lo dice.
- **«No es un pronóstico».** Aparece junto a la cifra principal. El chip ámbar del estado del evento (2) indica cuándo existirá un pronóstico real: 16 días antes. A partir de ahí se muestran los dos datos por separado, sin mezclarlos.
- **Estados de los datos (2, 7).** Preparado, parcial y pendiente, con lo que significa cada uno. Una zona sin climatología muestra igualmente su fase y su hora, y nunca recibe datos de otro lugar.
- **Resto de zonas (7).** En el mockup, las 258 zonas de este eclipse cuya climatología viene de Copernicus (68 con totalidad, como Tarifa, Cádiz o Luxor) se resumían en una línea aparte. En la aplicación aparecen en la lista y en el orden «Recomendado» como las demás, con la puntuación calculada con la misma fórmula, y la cabecera de la lista indica cuántas zonas usan esa fuente. Si una zona aún no tiene climatología, la tarjeta lo dice.
- **Límite de la estimación (5).** Se recuerda que el cielo despejado se estima en celdas de unos 28 km y puede diferir de lo que se vea desde un punto concreto.
- **Errores de carga.** Se mantienen los mensajes de la app actual: datos no encontrados, evento todavía sin preparar o país sin zonas que alcancen el 70 % de ocultación.
- **Servicios en directo que fallan.** Las instancias públicas de OpenStreetMap se saturan a menudo: la app consulta tres a la vez y usa la primera que responde; si fallan todas, recurre a una búsqueda más rápida pero parcial (solo alojamientos con «hotel» en el nombre) y lo dice. Sin conexión, cada bloque lo indica sin afectar al resto de la página, y los enlaces a Google Maps y Booking siguen disponibles.
- **Cobertura desigual de los datos abiertos.** El número de alojamientos se presenta como un mínimo: OpenStreetMap es muy completo en Europa y escaso en zonas como el Alto Egipto o Libia. Si no hay ninguno, el panel lo dice y remite a los buscadores.
- **Fechas lejanas y tarifas atípicas.** Para eclipses lejanos muchas agencias aún no publican tarifas o devuelven importes provisionales: en Málaga, para agosto de 2027, la mayoría de hoteles rondan los 750 € por noche (la demanda del eclipse es real), pero alguno aparece a casi 8.000 €. Las tarifas de más de 4 veces la más barata de la zona y más de 500 € se tachan y se marcan como «Precio atípico: verifícalo», al final de la lista y fuera del mapa; los alojamientos sin tarifa se resumen en una línea. A más de 11 meses vista se añade un aviso.

### Facilidad de uso

- **Sin registro y sin servidor**: se abre un archivo y se consulta. El catálogo, la astronomía y la climatología están guardados en el equipo; solo el panel del destino necesita conexión, y sin ella el resto funciona igual. Al servicio externo solo se envían las coordenadas del destino, nunca la ubicación del usuario.
- **Modo noche.** Sigue la preferencia del sistema y se puede cambiar con un botón en la cabecera, que recuerda la elección. Es útil para consultar la app de noche o en el lugar de observación, como en un eclipse lunar, sin un fondo blanco que deslumbre. Todos los colores, también los del mapa, tienen su versión oscura.
- La lista y el mapa están **sincronizados**: seleccionar en uno resalta en el otro. El mapa ampliado se **desplaza arrastrando** con el ratón o el dedo, y un arrastre no selecciona por error el país o el punto donde termina.
- **Explorar zonas cercanas sin perder el mapa.** El mapa de zonas usa teselas de calles (gris oscuro en modo noche) con los países disponibles sombreados encima. La rueda del ratón acerca hacia el cursor hasta el nivel de calle y, al ampliar, cada punto muestra su nombre. Pulsar un punto abre sus datos en una **ficha junto al mapa** (fase, duración, hora local, cielo despejado y lluvia con su rango) sin desplazar la página; la ficha ofrece «Elegir como destino» y «Ver la tarjeta completa». Si el punto pulsado se solapa con otros, el mapa se acerca a ellos y la ficha los lista, empezando por el más cercano, para elegir el correcto. Los contornos de los países son los de Natural Earth a escala 1:110 millones y de cerca no coinciden con las fronteras del mapa base, así que su sombreado se atenúa al ampliar. Sin conexión, el mapa se dibuja solo con esos contornos.
- **Guía de tipos de eclipse** en una página aparte y no en un desplegable. Quien no sabe qué diferencia un eclipse anular de uno total entiende qué va a ver antes de elegir destino, y la pantalla principal no se alarga para quien ya lo sabe. El enlace bajo el título lleva directamente al tipo del eclipse elegido. Las fotos se guardan en la app para que funcione sin conexión.
- **Volver arriba.** Al bajar más de una pantalla aparece un botón flotante en la esquina inferior derecha que devuelve al principio de la página sin tener que desplazarse a mano. Está en el planificador y en la guía, deja el foco del teclado en la cabecera y evita la animación si el sistema pide reducir el movimiento.
- **Comparar sin desplazarse entre tarjetas.** Con «Comparar con otras zonas» se reúnen hasta tres zonas en una tabla, una columna por zona y una fila por dato, con el mejor valor de cada fila resaltado y escrito («Mejor»), no solo coloreado. Desde la tabla se puede elegir directamente el destino. Se limita a tres porque más columnas ya no caben en pantalla y la comparación deja de ser de un vistazo.
- Se mantiene la accesibilidad de la app actual: navegación con teclado, enlace para saltar al selector, regiones anunciadas a lectores de pantalla y diseño adaptable al móvil.

## 5. Continuidad hacia el MVP final

### Qué incluye el MVP y qué queda como mejora

| Parte del frontal | MVP | Situación actual |
|---|---|---|
| Selector de tipo, eclipse y país (1) | ✔ | Ya existe |
| Orden «Recomendado / Cielo despejado / Duración» (1) | ✔ | Ya implementado: «Ordenar por» con Recomendado (por defecto), Cielo despejado habitual, Disco solar oculto (o Altura de la Luna) y Duración. «Recomendado» usa la puntuación del Gold, que la exportación reproduce en cada zona (`phase_priority`, `recommendation_score`) |
| Estado del evento, días que faltan y aviso de pronóstico (2) | ✔ | Ya implementado: bajo el título, «Faltan N días» y la fecha desde la que habrá pronóstico real (16 días antes del primer máximo del evento), con la fecha del navegador |
| Ranking con barra de rango y categoría (3) | ✔ | Ya implementado en cada tarjeta: rango al 95 % (barra) y categoría |
| Vista compacta del ranking en filas (3) | Mejora futura | Las tarjetas ya muestran el ranking; las filas servirían para comparar muchas zonas de un vistazo |
| Mapa centrado en la región (4) | ✔ | Ya implementado: mapa con teselas que se encuadra en el país elegido |
| Puntos del mapa coloreados por categoría (4) | ✔ | Ya implementado: verde azulado para «alta», ámbar para «media», gris para «baja» y hueco para la climatología pendiente, con leyenda; la categoría también va en el texto del punto para lectores de pantalla |
| Zoom con la rueda, nombres al ampliar y ficha de la zona junto al mapa (4, 5) | ✔ | Ya implementado, con selector de zonas solapadas |
| Detalle con recuento, datos del eclipse y días cercanos (5) | ✔ | Los datos ya están en la tarjeta («Clima en los días cercanos») |
| Hora local además de UTC (3, 5) | ✔ | Ya implementado: zona horaria IANA de la localidad GeoNames más cercana del mismo país; el navegador aplica el horario de verano («10:47 CEST · 08:47 UTC» en Ceuta) |
| Añadir al calendario (.ics) (6) | ✔ | Ya implementado: botón en cada tarjeta y en la ficha del mapa. El archivo se genera en el navegador con el máximo del lugar (hora UTC, que el calendario pasa a la local), la fase, la ocultación, lo habitual del cielo y un aviso el día anterior |
| Estados, zonas pendientes y textos de incertidumbre (7) | ✔ | Ya implementado: estado del evento, zonas con climatología pendiente y rango al 95 % de cada porcentaje |
| Porcentajes presentados como lo habitual del lugar y la época, no como pronóstico | ✔ | Ya implementado en las tarjetas, la ficha del mapa, la lista de zonas y la nota «Cómo leer la climatología» |
| Modo noche con botón en la cabecera | ✔ | Ya implementado |
| Botón flotante para volver arriba | ✔ | Ya implementado en el planificador y en la guía (`app/back-to-top.js`) |
| Zonas de Copernicus visibles en la lista (7) | ✔ | En lugar de agruparlas en una línea, como en el mockup, aparecen en la lista y en el orden «Recomendado»; la cabecera indica cuántas usan esa fuente |
| Desplazar el mapa ampliado arrastrando | ✔ | Ya implementado |
| Guía de tipos de eclipse enlazada desde cada evento | ✔ | Ya implementado (`app/eclipses.html`) |
| Zonas de la franja central aunque no estén en la lista NASA (Ceuta, Tarifa, Cádiz o Málaga en 2027) | ✔ | Ya implementado con GeoNames |
| Comparar dos o tres destinos lado a lado (6) | ✔ | Ya implementado: «Comparar con otras zonas» en cada tarjeta y en la ficha del mapa abre una tabla con una columna por zona (hasta 3) que resalta el mejor valor de cada fila. La duración solo se resalta entre zonas de la misma fase, porque la totalidad y la duración visible de una parcial no son comparables |
| Descargar el resumen del destino (6) | Mejora futura | — |
| Alojamiento cercano con mapa y enlaces a precio real (8) | ✔ | Ya implementado: OpenStreetMap en directo, enlaces a Booking y Google Hoteles con las fechas elegidas y a Google Maps para la ubicación (`app/live.js`) |
| Precio por noche para las fechas del eclipse (8) | ✔ (local) | Ya implementado con el servidor local (`src/app_server.py`) y Xotelo; requiere una clave gratuita de RapidAPI. En la versión publicada quedan los enlaces a Booking y Google Hoteles con las fechas |
| Precio por noche también en la versión publicada | Mejora futura | Necesita un intermediario en la nube que guarde la clave y haga las consultas, porque Xotelo no admite peticiones desde otras páginas web |
| Fechas y personas a elección, disponibilidad orientativa y total de la estancia (8) | ✔ | Formulario del panel del destino; las fechas y personas viajan a Xotelo y a los enlaces de Booking |
| Fotos del alojamiento elegido (8) | ✔ | TripAdvisor (a través del servidor local) y Wikimedia Commons en un radio de 150 m, con autor y licencia |
| Pronóstico real del destino cuando faltan 16 días o menos | ✔ | Ya implementado: Open-Meteo en directo en el panel del destino |
| Pronóstico operativo integrado en el ranking | Mejora futura | El pipeline ya guarda el estado del pronóstico (`forecast_status.json`) |
| Capacidad de alojamiento como criterio del ranking | Mejora futura | Exigiría guardar los alojamientos en el pipeline para que el orden sea reproducible |
| Franja de totalidad dibujada en el mapa | Mejora futura | — |
| Climatología de las localidades GeoNames que mejoran la fase de su país | ✔ | Ya implementado: Open-Meteo para la de mayor duración y la más poblada (16 localidades en la ventana; en 2027, Málaga, Gibraltar y Ceuta) |
| Climatología del resto de zonas con Copernicus CDS (ERA5 por celda, sin cuota por ubicación) | ✔ | Ya implementado para los eclipses solares (`src/eclipse_era5_cds.py`). En 2027, frente a Open-Meteo en las 14 zonas con ambas fuentes: diferencia media de 1 punto en cielo despejado (máxima 13) y 0,4 en lluvia |

### Cómo se conecta con los datos y el modelo

El frontal no calcula nada por su cuenta: **lee la exportación del pipeline** (`data/gold/planner_data.js`), que se genera a partir del Gold y de la decisión del experimento de ML. Así se puede abrir sin servidor y sin red, y la app y los datos siempre corresponden a la misma versión. El panel del destino es la única parte que consulta servicios externos en el momento (Open-Meteo para el pronóstico y OpenStreetMap para los alojamientos) y no modifica ningún dato del Gold.

```mermaid
flowchart LR
    B[Bronze<br/>NASA, Open-Meteo,<br/>GeoNames, Copernicus] --> S[Silver] --> G[Gold<br/>location_ranking.csv<br/>planning_ml_dataset.csv]
    G --> M[Experimento ML<br/>query_predictions.csv<br/>climatología + categoría]
    G --> X[Exportación<br/>planner_data.js]
    M --> X
    X --> F[Frontal<br/>app/index.html]
    L[En directo, al elegir destino<br/>Open-Meteo: pronóstico<br/>OpenStreetMap: alojamientos] --> F
```

| Elemento del frontal | Campo | Origen | ¿Exportado hoy? |
|---|---|---|---|
| Lista de eclipses y estado | `event_date`, `eclipse_type`, `status`, `forecast_status` | Catálogo NASA y pipeline | Sí |
| Fase, duración, hora UTC, altura del Sol | `local_phase`, `phase_duration_s`, `peak_time_utc`, `body_altitude_deg` | Circunstancias locales | Sí |
| Probabilidad de cielo despejado y lluvia | `clear_probability_pct`, `rain_probability_pct`, `valid_cloud_years` | Climatología 30 años = decisión del experimento de ML | Sí |
| Días cercanos | `climate_by_day` | Climatología ±2 días | Sí |
| **Rango al 95 %** | `clear_range_pct`, `rain_range_pct` (de `clear_lower95`… o el mismo intervalo de Wilson en zonas de Copernicus) | `location_ranking.csv` | Sí |
| **Categoría** | `clear_band`, `rain_band` | Mismos umbrales que el experimento de ML (25 % y 50 %), comprobado por un test | Sí |
| **Orden recomendado** | `phase_priority`, `recommendation_score` (igual a `score`) | `location_ranking.csv` | Sí |
| **Hora local** | `timezone` (IANA) | Localidad GeoNames más cercana del mismo país (Bronze, sin red) | Sí |

La exportación ya incluye rango, categoría y zona horaria, sin nuevas descargas ni modelos nuevos; también exporta, para el orden «Recomendado», la prioridad de fase y la puntuación del Gold de cada zona (`phase_priority`, `recommendation_score`). En las zonas de Copernicus, que no están en el ranking del Gold, se calcula con la misma fórmula y los mismos pesos; un test comprueba que en los destinos del Gold coincide con su `score`. Tras cada cambio en `src/` se regeneran las salidas sin red y se comprueba con `python src/eclipse_pipeline.py --verify` que datos, informes y código siguen siendo de la misma versión. Si en el futuro un modelo supera a la climatología con la regla de selección del experimento de ML, solo cambiaría el origen de `clear_probability_pct` y `rain_probability_pct`: el frontal seguiría igual.
