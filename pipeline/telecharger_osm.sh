#!/usr/bin/env bash
# Télécharge l'extrait France d'OpenStreetMap et le filtre pour le calque Transports (job « transports » du workflow).
#
# Sources essayées dans l'ordre (choix de Bruno du 7/12/2026, après des téléchargements Geofabrik de plus de 55 min
# depuis Actions à partir du 1/12) :
#   1. OpenStreetMap France (download.openstreetmap.fr), extrait mis à jour chaque jour ;
#   2. Geofabrik (download.geofabrik.de), en secours ;
#   3. en dernier recours, OpenStreetMap France même en retard (jusqu'à 24 jours, sous le seuil de 25 jours de
#      pipeline/transports.py) : mieux qu'aucun calque.
# Chaque source a son propre délai et un âge maximal d'extrait : le 7/12/2026, l'extrait d'OpenStreetMap France arrivait
# en 3 min mais datait de 14 jours, Geofabrik en 28 min avec les données de la veille.
#
# Sorties : filtre-neuf.osm.pbf (extrait filtré, environ 15 Mo) et source-osm.txt (page de la source utilisée).
# Code de sortie 1 si aucune source n'a abouti : le job garde alors la version précédente.
set -u

# url|page|délai en minutes|âge maximal de l'extrait en jours
SOURCES=(
  "https://download.openstreetmap.fr/extracts/europe/france-latest.osm.pbf|https://download.openstreetmap.fr/extracts/europe/|30|7"
  "https://download.geofabrik.de/europe/france-latest.osm.pbf|https://download.geofabrik.de/europe/france.html|45|7"
  "https://download.openstreetmap.fr/extracts/europe/france-latest.osm.pbf|https://download.openstreetmap.fr/extracts/europe/|15|24"
)

rm -f filtre-neuf.osm.pbf source-osm.txt

for s in "${SOURCES[@]}"; do
  IFS='|' read -r url page minutes age_max <<< "$s"
  rm -f france.osm.pbf
  echo "::group::$url (au plus $minutes min)"
  debut=$(date +%s)
  # Avancement toutes les 5 minutes, pour savoir à quel débit la source répond.
  ( while sleep 300; do
      [ -f france.osm.pbf ] && echo "  $(( ($(date +%s) - debut) / 60 )) min : $(du -m france.osm.pbf | cut -f1) Mo reçus"
    done ) &
  avancement=$!
  # curl abandonne aussi un transfert bloqué (moins de 200 ko/s pendant 3 minutes).
  timeout "${minutes}m" curl -sSfL --retry 3 --retry-delay 30 --speed-limit 200000 --speed-time 180 -o france.osm.pbf "$url"
  code=$?
  kill "$avancement" 2>/dev/null
  duree=$(( ($(date +%s) - debut) / 60 ))
  echo "::endgroup::"
  if [ "$code" -ne 0 ]; then
    echo "! $url : échec après $duree min (code $code$([ "$code" -eq 124 ] && echo ', délai dépassé'))"
    continue
  fi
  echo "$url : $(du -m france.osm.pbf | cut -f1) Mo en $duree min"

  date_osm=$(osmium fileinfo -g header.option.osmosis_replication_timestamp france.osm.pbf 2>/dev/null)
  if [ -n "$date_osm" ]; then
    age=$(( ($(date +%s) - $(date -d "$date_osm" +%s)) / 86400 ))
    echo "données OSM du $date_osm ($age jours)"
    if [ "$age" -gt "$age_max" ]; then
      echo "! $url : extrait trop ancien (plus de $age_max jours), source suivante"
      continue
    fi
  fi

  if osmium tags-filter france.osm.pbf \
      r/route=subway,monorail,light_rail,tram,train,funicular,aerialway \
      r/route_master=subway,monorail,light_rail,tram,train,funicular,aerialway \
      w/aerialway=cable_car,gondola \
      nwr/railway=station,halt,tram_stop nwr/public_transport=station \
      -o filtre-neuf.osm.pbf --overwrite; then
    rm -f france.osm.pbf
    echo "$page" > source-osm.txt
    ls -lh filtre-neuf.osm.pbf
    exit 0
  fi
  echo "! $url : filtrage osmium en échec, source suivante"
  rm -f filtre-neuf.osm.pbf
done

rm -f france.osm.pbf
echo "aucune source n'a fourni d'extrait OSM"
exit 1
