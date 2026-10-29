"""Keep native vision modules loaded across temporary sys.modules patches."""

from importlib import import_module
from importlib.util import find_spec

# patch.dict restores a full sys.modules snapshot. Import native extensions before
# any such snapshot so they cannot be removed and initialized a second time.
# PIL.Image also loads Pillow's native imaging extension.
for package, module in (
    ('numpy', 'numpy'),
    ('cv2', 'cv2'),
    ('av', 'av'),
    ('PIL', 'PIL.Image'),
):
    if find_spec(package) is not None:
        import_module(module)
