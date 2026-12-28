import unittest
from unittest.mock import patch
from scripts.heat_sidecar import collect

DET=b'var file_times = {"1":"12/27/2026"}; var last_updated = "2026-12-27 23:51 UTC";'
PROB=b'["data/latest/HeatRisk.20261227.t12z.probability.1227.Level3.tif"]'
TIFF=b'II*\0\x08\x00\x00\x00'
class HeatSidecarTests(unittest.TestCase):
    def test_collect_coherent_fixed_products(self):
        def read(p):
            return DET if p=='data/FileTimes.js' else PROB if p.endswith('files.json') else TIFF
        x=collect(read)
        self.assertEqual(x['schema'],'wpc-idss-heat-v1')
        self.assertEqual(len(x['det']['rasters']),7)
        self.assertEqual(len(x['prob']['rasters']),1)
    def test_changed_catalog_is_not_new_edition(self):
        calls=0
        def read(p):
            nonlocal calls
            if p=='data/FileTimes.js':
                calls+=1
                return DET if calls==1 else DET+b' '
            if p.endswith('files.json'):return PROB
            return TIFF
        self.assertEqual(collect(read)['det']['status'],'unavailable')
    def test_invalid_tiff_and_arbitrary_catalog_path_are_rejected(self):
        def read(p):
            return DET if p=='data/FileTimes.js' else b'["../../private"]' if p.endswith('files.json') else b'bad'
        x=collect(read)
        self.assertEqual(x['det']['rasters'],{})
        self.assertEqual(x['prob']['status'],'unavailable')
