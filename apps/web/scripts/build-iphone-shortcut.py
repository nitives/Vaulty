#!/usr/bin/env python3
"""Generate the credential-free iPhone share-sheet workflow, then sign on macOS.

Run: python3 apps/web/scripts/build-iphone-shortcut.py
     shortcuts sign --mode anyone --input /private/tmp/Save-to-Vaulty.unsigned.shortcut \
       --output apps/web/public/shortcuts/Save-to-Vaulty.shortcut

The signed file contains two import questions; it never contains a user's key.
Apple action names/parameters were checked against macOS WorkflowKit definitions.
"""
import json
import plistlib
from pathlib import Path
import uuid

ROOT = Path(__file__).resolve().parents[3]
actions = []

def action(name, **parameters):
    identifier = str(uuid.uuid5(uuid.NAMESPACE_URL, f"vaulty-shortcut:{len(actions)}:{name}")).upper()
    parameters["UUID"] = identifier
    actions.append({"WFWorkflowActionIdentifier": "is.workflow.actions." + name, "WFWorkflowActionParameters": parameters})
    return {"Type": "ActionOutput", "OutputUUID": identifier, "OutputName": name}

def attachment(value):
    return {"Value": value, "WFSerializationType": "WFTextTokenAttachment"}

def text(value="", variable=None):
    return text_tokens(value, *([] if variable is None else [variable]))

def text_tokens(*parts):
    value = ""
    attachments = {}
    for part in parts:
        if isinstance(part, str):
            value += part
        else:
            position = len(value.encode("utf-16-le")) // 2
            attachments[f"{{{position}, 1}}"] = part
            value += "\ufffc"
    return {"Value": {"string": value, "attachmentsByRange": attachments}, "WFSerializationType": "WFTextTokenString"}

def dictionary(values):
    return {"Value": {"WFDictionaryFieldValueItems": [{"WFItemType": 0, "WFKey": text(key), "WFValue": value} for key, value in values.items()]}, "WFSerializationType": "WFDictionaryFieldValue"}

def variable(name):
    return {"Type": "Variable", "VariableName": name}

endpoint = json.loads((ROOT / "apps/web/public-config.json").read_text())["url"].rstrip("/") + "/functions/v1/shortcut-capture"
address = action("gettext", WFTextActionText=endpoint)
action("setvariable", WFVariableName="Vaulty Upload Address", WFInput=attachment(address))
key = action("gettext", WFTextActionText="Paste your Vaulty Shortcut key")
action("setvariable", WFVariableName="Vaulty Key", WFInput=attachment(key))

# Safari can share several representations together (URL, PDF and Safari Web
# Page). Select one item before reading its type, so a list of type names cannot
# fall through every branch. Keep that same item for the selected upload path.
shared_input = action("getitemfromlist", WFInput=attachment({"Type": "ExtensionInput"}),
                      WFItemSpecifier="First Item")
kind = action("getitemtype", WFInput=attachment(shared_input))

def begin_type_branch(label, names):
    group = str(uuid.uuid5(uuid.NAMESPACE_URL, "vaulty-shortcut:share-kind:" + label)).upper()
    conditions = {
        "WFSerializationType": "WFContentPredicateTableTemplate",
        "Value": {
            "WFActionParameterFilterPrefix": 0,  # Any condition is true.
            "WFContentPredicateBoundedDate": False,
            "WFActionParameterFilterTemplates": [
                {"WFCondition": 4, "WFConditionalActionString": name,
                 "WFInput": {"Type": "Variable", "Variable": attachment(kind)}}
                for name in names
            ],
        },
    }
    action("conditional", WFControlFlowMode=0, GroupingIdentifier=group,
           WFConditions=conditions)
    return group

def otherwise(group):
    action("conditional", WFControlFlowMode=1, GroupingIdentifier=group)

def end_branch(group):
    action("conditional", WFControlFlowMode=2, GroupingIdentifier=group)

def remember_response(response):
    action("setvariable", WFVariableName="Vaulty Response", WFInput=attachment(response))

authorization = {"Authorization": text("Bearer ", variable("Vaulty Key"))}
upload_address = variable("Vaulty Upload Address")
photos = begin_type_branch("photo", ["Image", "Photo Media", "Photos App Media"])
image = action("image.convert", WFInput=attachment(shared_input),
               WFImageFormat="JPEG", WFImageCompressionQuality=0.85, WFImagePreserveMetadata=True)
headers = dictionary({**authorization, "Content-Type": text("image/jpeg")})
photo_response = action("downloadurl", WFURL=text(variable=upload_address),
       WFHTTPMethod="POST", WFHTTPBodyType="File", WFHTTPHeaders=headers, WFRequestVariable=attachment(image))
remember_response(photo_response)
otherwise(photos)

links = begin_type_branch("link", ["URL", "Safari Web Page"])
# Safari shares a page object, whose text can contain many unrelated links.
# Read its canonical URL explicitly, and keep native URL inputs as URLs.
safari = begin_type_branch("safari-page", ["Safari Web Page"])
page_url = action("properties.safariwebpage", WFInput=attachment(shared_input),
                  WFContentItemPropertyName="Page URL")
action("setvariable", WFVariableName="Vaulty Link", WFInput=attachment(page_url))
otherwise(safari)
action("setvariable", WFVariableName="Vaulty Link", WFInput=attachment(shared_input))
end_branch(safari)
# Share input may contain a collection. Serialize one native URL as a string,
# rather than joining several URLs into an invalid JSON url field.
first_url = action("getitemfromlist", WFInput=attachment(variable("Vaulty Link")),
                   WFItemSpecifier="First Item")
url = action("gettext", WFTextActionText=text(variable=first_url))
link_response = action("downloadurl", WFURL=text(variable=upload_address), WFHTTPMethod="POST",
       WFHTTPBodyType="JSON", WFHTTPHeaders=dictionary(authorization),
       WFJSONValues=dictionary({"url": text(variable=url)}))
remember_response(link_response)
otherwise(links)

notes = begin_type_branch("text", ["Text", "Rich Text"])
note_response = action("downloadurl", WFURL=text(variable=upload_address), WFHTTPMethod="POST",
       WFHTTPBodyType="JSON", WFHTTPHeaders=dictionary(authorization),
       WFJSONValues=dictionary({"text": text(variable=shared_input)}))
remember_response(note_response)
otherwise(notes)

# Pass files unchanged; the upload endpoint validates MP3 frames before storing
# them. Native Name may omit the extension, so the server restores .mp3.
name = action("getitemname", WFInput=attachment(shared_input), GetWebPageTitle=False)
encoded_name = action("urlencode", WFEncodeMode="Encode", WFInput=text(variable=name))
audio_response = action("downloadurl", WFURL=text_tokens(upload_address, "?filename=", encoded_name),
       WFHTTPMethod="POST", WFHTTPBodyType="File",
       WFHTTPHeaders=dictionary({**authorization, "Content-Type": text("application/octet-stream")}),
       WFRequestVariable=attachment(shared_input))
remember_response(audio_response)
end_branch(notes)
end_branch(links)
end_branch(photos)
message = action("getvalueforkey", WFInput=attachment(variable("Vaulty Response")), WFDictionaryKey="message", WFGetDictionaryValueType="Value")
action("showresult", Text=text(variable=message))

workflow = {
    "WFWorkflowName": "Save to Vaulty",
    "WFWorkflowClientVersion": "3036.0.4",
    "WFWorkflowMinimumClientVersion": 3010,
    "WFWorkflowMinimumClientVersionString": "3010",
    "WFWorkflowIcon": {"WFWorkflowIconStartColor": 4282601983, "WFWorkflowIconGlyphNumber": 61440},
    "WFWorkflowTypes": ["ActionExtension"],
    "WFWorkflowInputContentItemClasses": [
        "WFImageContentItem", "WFURLContentItem", "WFSafariWebPageContentItem",
        "WFStringContentItem", "WFRichTextContentItem", "WFGenericFileContentItem", "WFAVAssetContentItem",
    ],
    "WFWorkflowOutputContentItemClasses": [],
    "WFWorkflowHasShortcutInputVariables": True,
    "WFWorkflowHasOutputFallback": False,
    "WFWorkflowActions": actions,
    "WFWorkflowImportQuestions": [
        {"ActionIndex": 0, "ParameterKey": "WFTextActionText", "Category": "Parameter",
         "Text": "Paste the Upload address from Vaulty Settings → Sync → iPhone Shortcut.", "DefaultValue": endpoint},
        {"ActionIndex": 2, "ParameterKey": "WFTextActionText", "Category": "Parameter",
         "Text": "Paste your private Shortcut key from Vaulty Settings → Sync. Keep it private.", "DefaultValue": ""},
    ],
}
source = ROOT / "apps/web/public/shortcuts/Save-to-Vaulty.workflow.json"
source.write_text(json.dumps(workflow, ensure_ascii=False, indent=2) + "\n")
unsigned = Path("/private/tmp/Save-to-Vaulty.unsigned.shortcut")
unsigned.write_bytes(plistlib.dumps(workflow, fmt=plistlib.FMT_BINARY, sort_keys=False))
print(f"Generated {len(actions)} actions, two import questions: {unsigned}")
