import pytest

from m9_match import catalog as cat


@pytest.mark.parametrize(
    "dsn",
    [
        "postgresql://keyif:keyif@localhost:5432/keyif_m9",
        "postgresql://keyif:keyif@localhost:5432/keyif",
        "postgresql://keyif:keyif@localhost:5432/keyif_mobile",
        "postgresql://u:p@db.renoda.app:5432/keyif_m9_catalog",
        "postgresql://u:p@10.0.0.2:5432/keyif_m9_catalog",
        "mysql://u:p@localhost/keyif_m9_catalog",
    ],
)
def test_dsn_guard_refuses(dsn):
    with pytest.raises(ValueError):
        cat.check_dsn(dsn)


def test_default_dsn_allowed():
    p = cat.check_dsn(cat.DEFAULT_DSN)
    assert p["database"] == "keyif_m9_catalog" and p["host"] == "localhost" and p["port"] == 5432


def test_sql_is_select_only():
    sql = cat.IMAGES_SQL.upper()
    assert sql.lstrip().startswith("SELECT")
    for word in ("INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "TRUNCATE"):
        assert word not in sql


class FakeConn:
    def __init__(self, rows):
        self.rows, self.calls = rows, []

    def run(self, sql, **params):
        self.calls.append((sql, params))
        return self.rows


def test_fetch_image_refs_maps_rows_without_a_database():
    conn = FakeConn([("i1", "p1", "https://assets.renoda.app/a.jpg", 0, "kanepe", "Sofa"), ("i2", "p1", "https://assets.renoda.app/b.jpg", None, "kanepe", None)])
    refs = cat.fetch_image_refs(conn, ["kanepe"])
    assert [r.image_id for r in refs] == ["i1", "i2"] and refs[1].sort_order == 0 and refs[0].product_name == "Sofa"
    assert conn.calls[0][1] == {"priority": ["kanepe"]}


def test_manifest_roundtrip(tmp_path):
    refs = [cat.ImageRef("i1", "p1", "https://assets.renoda.app/a.jpg", 1, "sehpa", "x")]
    cat.write_manifest(tmp_path / "m.jsonl", refs)
    assert cat.read_manifest(tmp_path / "m.jsonl") == refs


def test_mapped_slugs_from_repo_taxonomy():
    slugs = cat.mapped_slugs()
    assert "kanepe" in slugs and "yemek-masasi" in slugs and len(slugs) > 30


def test_empty_priority_list_skips_any_clause():
    conn = FakeConn([])
    cat.fetch_image_refs(conn, [])
    sql, params = conn.calls[0]
    assert "ANY" not in sql and params == {} and sql.lstrip().startswith("SELECT")
    cat.fetch_image_refs(conn, ["kanepe"])
    assert "ANY(:priority)" in conn.calls[1][0]
