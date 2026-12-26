SELECT concat_ws('|',c.relname,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod),
    a.attnotnull::text,coalesce(pg_catalog.pg_get_expr(d.adbin,d.adrelid),'')) AS signature
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON c.oid=a.attrelid
 LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
 WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
 ORDER BY 1;
