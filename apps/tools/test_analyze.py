import unittest
from analyze import analyze

class InspectionTests(unittest.TestCase):
    def test_literal_pipeline_and_aliases(self):
        source = 'from transformers import pipeline as make\nimport gradio as gr\nMODEL="org/model"\np=make("sentiment-analysis", model=MODEL, device=-1)\ngr.Interface.from_pipeline(p).launch()'
        self.assertEqual(analyze({'app.py': source})['pipeline'], {'task': 'text-classification', 'model': 'org/model'})

    def test_no_execution_and_external_dependencies(self):
        for extra, reason in [('import spaces', 'remote_service'), ('import openai', 'remote_service'), ('import custom', 'custom_environment'), ('import os\nx=os.environ["KEY"]', 'environment_variables'), ('eval("print(1)")', 'dynamic_configuration'), ('x.cuda()', 'gpu_required'), ('import gradio as gr\ngr.load("spaces/foo")', 'remote_service')]:
            with self.subTest(extra=extra):
                self.assertEqual(analyze({'app.py': 'from transformers import pipeline\np=pipeline("fill-mask", model="org/model")\n'+extra})['reason'], reason)

    def test_dynamic_model_multi_model_and_cuda_arguments(self):
        for source in ['model=input()', 'model="org/model", device=0', 'model="org/model", device=pick_device()', 'model="org/model", token="secret"', 'model="org/model", trust_remote_code=True']:
            self.assertNotIn('pipeline', analyze({'app.py': 'from transformers import pipeline\np=pipeline("fill-mask", '+source+')'}))
        self.assertNotIn('pipeline', analyze({'app.py': 'from transformers import pipeline\np=pipeline("fill-mask",model="org/a")\nq=pipeline("fill-mask",model="org/b")'}))

    def test_requirements_and_all_source_files_are_inspected(self):
        source = 'from transformers import pipeline\np=pipeline("fill-mask", model="org/model")'
        self.assertEqual(analyze({'app.py':source, 'helper.py':'import requests'})['reason'], 'remote_service')
        self.assertEqual(analyze({'app.py':source, 'requirements.txt':'git+https://example.com/package.git'})['reason'], 'custom_dependencies')
        self.assertIn('pipeline', analyze({'app.py':source, 'requirements.txt':'gradio\ntransformers\nhttpx==0.24.1'}))

if __name__ == '__main__':
    unittest.main()
