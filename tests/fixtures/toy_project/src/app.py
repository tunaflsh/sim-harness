def render(scene):
    """Pretend renderer: returns the brightness of a scene."""
    return sum(scene) / max(len(scene), 1)


if __name__ == "__main__":
    print(render([0.2, 0.4, 0.6]))
