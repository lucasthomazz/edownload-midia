from os import environ
from pathlib import Path
import tempfile

# Keep Python libraries on the verified tmpfs even if it fills up.
tempfile.tempdir = environ["TMPDIR"]

from spotdl import console_entry_point
from spotdl.download import downloader
from spotdl.providers.audio import base


def media_temp_path():
    # Both spotDL modules bind their own reference to get_temp_path.
    return Path(tempfile.tempdir)


downloader.get_temp_path = media_temp_path
base.get_temp_path = media_temp_path

if __name__ == "__main__":
    console_entry_point()
