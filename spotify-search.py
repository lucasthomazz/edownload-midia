import json
import sys

from ytmusicapi import YTMusic


results = YTMusic().search(sys.argv[1], filter="songs", limit=5)
print(json.dumps([
    {
        "id": result.get("videoId"),
        "title": result.get("title"),
        "artists": [artist.get("name") for artist in result.get("artists", [])],
        "duration": result.get("duration_seconds"),
    }
    for result in results[:5]
]))
