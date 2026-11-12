-- Search-as-you-type: the word still being typed matches as a prefix ("kane" finds "Kanepe", "masa l" finds "Masa lambası").
-- The Turkish stemmer cuts words hard ("koltuk" -> 'kol'), so a stemmed prefix misses ("kolt" is not a prefix of 'kol')
-- and would also widen full words ('kol':* finds "kolye"). The vector therefore also keeps the unstemmed words of the
-- name, vendor, category and tags ('simple' config); only the last word is matched as a prefix against them, ORed with
-- the unchanged full-word query, so finished searches keep their results.

-- 1. Vector: the stemmed parts as before, plus unstemmed words of everything but the description.
CREATE OR REPLACE FUNCTION products_search_vector_refresh() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_vendor   text;
  v_category text;
  v_tags     text;
BEGIN
  SELECT company_name INTO v_vendor FROM vendor_profiles WHERE id = NEW.vendor_id;
  SELECT name INTO v_category FROM categories WHERE id = NEW.category_id;
  v_tags := array_to_string(coalesce(NEW.materials, '{}'), ' ') || ' ' ||
            array_to_string(coalesce(NEW.colours, '{}'), ' ') || ' ' ||
            array_to_string(coalesce(NEW.style_tags, '{}'), ' ');

  NEW."searchVector" :=
      setweight(to_tsvector('keyif_turkish', tr_fold(coalesce(NEW.name, ''))), 'A')
   || setweight(to_tsvector('keyif_turkish', tr_fold(coalesce(v_vendor, '') || ' ' || coalesce(v_category, ''))), 'B')
   || setweight(to_tsvector('keyif_turkish', tr_fold(v_tags)), 'C')
   || setweight(to_tsvector('keyif_turkish', tr_fold(coalesce(NEW.description, ''))), 'D')
   || setweight(to_tsvector('simple', tr_fold(coalesce(NEW.name, ''))), 'A')
   || setweight(to_tsvector('simple', tr_fold(coalesce(v_vendor, '') || ' ' || coalesce(v_category, ''))), 'B')
   || setweight(to_tsvector('simple', tr_fold(v_tags)), 'C');
  RETURN NEW;
END;
$$;

-- 2. Query: the full-word query as before, OR the same words with the last one as an unstemmed prefix. The prefix applies
-- only while a plain word ends the query: not after a space, inside quotes, after "-" (negation) or as the "or" operator.
-- A lone single letter is not a prefix (it would list nearly everything); after other words it is ("masa l").
CREATE OR REPLACE FUNCTION keyif_search_query(q text) RETURNS tsquery
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE STRICT AS $$
DECLARE
  folded    text := tr_fold(q);
  base      tsquery := websearch_to_tsquery('keyif_turkish', folded);
  last_word text;
  head_text text;
  head      tsquery;
  prefix    tsquery;
BEGIN
  last_word := substring(folded from '(?:^|\s)([[:alnum:]]+)$');
  IF last_word IS NULL OR last_word = 'or'
     OR (length(folded) - length(replace(folded, '"', ''))) % 2 = 1 THEN
    RETURN base;
  END IF;
  prefix := to_tsquery('simple', last_word || ':*');
  head_text := rtrim(left(folded, length(folded) - length(last_word)));
  -- "kanepe or kolt": the prefix is an alternative to the words before "or", not an extra required word.
  IF head_text ~ '(^|\s)or$' THEN
    head_text := rtrim(left(head_text, length(head_text) - 2));
    -- An empty text (or an empty tsquery literal) would log a NOTICE on every search, so it is never built: head stays NULL.
    IF head_text <> '' THEN head := websearch_to_tsquery('keyif_turkish', head_text); END IF;
    IF head IS NULL OR numnode(head) = 0 THEN RETURN base || prefix; END IF;
    RETURN base || head || prefix;
  END IF;
  IF head_text <> '' THEN head := websearch_to_tsquery('keyif_turkish', head_text); END IF;
  IF head IS NULL OR numnode(head) = 0 THEN
    RETURN CASE WHEN length(last_word) < 2 THEN base ELSE base || prefix END;
  END IF;
  RETURN base || (head && prefix);
END;
$$;

-- 3. Re-index existing products (the vector trigger fires on name; content_version is untouched as nothing changes).
UPDATE products SET name = name;
