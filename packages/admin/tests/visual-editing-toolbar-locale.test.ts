import type { Messages } from "@lingui/core";
import { describe, expect, it } from "vitest";

import { translateVisualEditingToolbarLabels } from "../src/locales/server.js";

describe("visual editing toolbar localization", () => {
	it("resolves every toolbar label from the active Lingui catalog", () => {
		const messages: Messages = {
			"visualEditing.publish": ["Publicar"],
			"visualEditing.publishing": ["Publicando…"],
			"visualEditing.sessionExpired": ["La sesión de edición ha caducado."],
			"visualEditing.refreshPage": ["Actualizar página"],
			"visualEditing.publishFailed": ["No se pudo publicar."],
			"visualEditing.editMode": ["Modo de edición"],
			"visualEditing.openInAdmin": ["Abrir en administración"],
			"visualEditing.hideToolbar": ["Ocultar barra de herramientas"],
			"visualEditing.draft": ["Borrador"],
			"visualEditing.published": ["Publicado"],
			"visualEditing.unpublishedChanges": ["Cambios sin publicar"],
			"visualEditing.unsaved": ["Sin guardar"],
			"visualEditing.saving": ["Guardando…"],
			"visualEditing.saved": ["Guardado"],
			"visualEditing.saveFailed": ["Error al guardar"],
			"visualEditing.image": ["Imagen"],
			"visualEditing.noImageSelected": ["Ninguna imagen seleccionada"],
			"visualEditing.altText": ["Texto alternativo"],
			"visualEditing.altTextPlaceholder": ["Describe la imagen"],
			"visualEditing.replaceImage": ["Reemplazar"],
			"visualEditing.uploadImage": ["Subir"],
			"visualEditing.removeImage": ["Quitar"],
			"visualEditing.mediaLibrary": ["Biblioteca de medios"],
			"visualEditing.back": ["Volver"],
			"visualEditing.loading": ["Cargando…"],
			"visualEditing.noImagesFound": ["No se encontraron imágenes"],
			"visualEditing.mediaLoadFailed": ["No se pudieron cargar los medios"],
			"visualEditing.uploadingFile": ["Subiendo ", ["filename"], "…"],
			"visualEditing.commentOnEntry": ["Comentar esta entrada"],
			"visualEditing.commentOnField": ["Comentar ", ["field"]],
			"visualEditing.commentsOnEntryCount": [
				"Comentarios en esta entrada: ",
				["count"],
				" abiertos",
			],
			"visualEditing.commentsOnFieldCount": [
				"Comentarios en ",
				["field"],
				": ",
				["count"],
				" abiertos",
			],
			"visualEditing.commentsOnEntry": ["Comentarios en esta entrada"],
			"visualEditing.commentsOnField": ["Comentarios en ", ["field"]],
			"visualEditing.noOpenComments": ["No hay comentarios abiertos"],
			"visualEditing.newComment": ["Escribe un comentario"],
			"visualEditing.comment": ["Comentar"],
			"visualEditing.writeReply": ["Escribe una respuesta"],
			"visualEditing.reply": ["Responder"],
			"visualEditing.resolve": ["Resolver"],
			"visualEditing.close": ["Cerrar"],
			"visualEditing.commentDeleted": ["Comentario eliminado"],
			"visualEditing.deletedUser": ["Usuario eliminado"],
			"visualEditing.unknownUser": ["Usuario desconocido"],
			"visualEditing.unnamedUser": ["Usuario sin nombre"],
			"visualEditing.onField": ["En ", ["field"]],
			"visualEditing.onBlock": ["Sobre un bloque"],
			"visualEditing.commentsLoadFailedReload": [
				"No se pudieron cargar los comentarios. Recarga la página para volver a intentarlo.",
			],
			"visualEditing.commentActionFailed": ["No se pudo guardar. Inténtalo de nuevo."],
			"visualEditing.showMoreReplies": [
				[
					"count",
					"plural",
					{
						offset: undefined,
						one: ["Mostrar ", "#", " respuesta más"],
						other: ["Mostrar ", "#", " respuestas más"],
					},
				],
			],
			"visualEditing.commentOnSelection": ["Comentar la selección"],
			"visualEditing.selectionTooLong": ["La selección es demasiado larga para comentarla"],
			"visualEditing.selectionOneParagraph": [
				"Selecciona texto de un solo párrafo para comentarlo",
			],
			"visualEditing.selectionUnsupported": [
				"Este texto no admite comentarios. Comenta el campo entero.",
			],
			"visualEditing.selectionUnkeyed": [
				"Este bloque aún no admite comentarios. Guarda la entrada y vuelve a intentarlo.",
			],
		};

		expect(translateVisualEditingToolbarLabels(messages, "es-ES")).toEqual({
			publish: "Publicar",
			publishing: "Publicando…",
			sessionExpired: "La sesión de edición ha caducado.",
			refreshPage: "Actualizar página",
			publishFailed: "No se pudo publicar.",
			editMode: "Modo de edición",
			openInAdmin: "Abrir en administración",
			hideToolbar: "Ocultar barra de herramientas",
			draft: "Borrador",
			published: "Publicado",
			unpublishedChanges: "Cambios sin publicar",
			unsaved: "Sin guardar",
			saving: "Guardando…",
			saved: "Guardado",
			saveFailed: "Error al guardar",
			image: "Imagen",
			noImageSelected: "Ninguna imagen seleccionada",
			altText: "Texto alternativo",
			altTextPlaceholder: "Describe la imagen",
			replaceImage: "Reemplazar",
			uploadImage: "Subir",
			removeImage: "Quitar",
			mediaLibrary: "Biblioteca de medios",
			back: "Volver",
			loading: "Cargando…",
			noImagesFound: "No se encontraron imágenes",
			mediaLoadFailed: "No se pudieron cargar los medios",
			uploadingFile: "Subiendo {filename}…",
			commentOnEntry: "Comentar esta entrada",
			commentOnField: "Comentar {field}",
			commentsOnEntryCount: "Comentarios en esta entrada: {count} abiertos",
			commentsOnFieldCount: "Comentarios en {field}: {count} abiertos",
			commentsOnEntry: "Comentarios en esta entrada",
			commentsOnField: "Comentarios en {field}",
			noOpenComments: "No hay comentarios abiertos",
			newComment: "Escribe un comentario",
			comment: "Comentar",
			writeReply: "Escribe una respuesta",
			reply: "Responder",
			resolve: "Resolver",
			close: "Cerrar",
			commentDeleted: "Comentario eliminado",
			deletedUser: "Usuario eliminado",
			unknownUser: "Usuario desconocido",
			unnamedUser: "Usuario sin nombre",
			onField: "En {field}",
			onBlock: "Sobre un bloque",
			commentsLoadFailed:
				"No se pudieron cargar los comentarios. Recarga la página para volver a intentarlo.",
			commentActionFailed: "No se pudo guardar. Inténtalo de nuevo.",
			showMoreReplies: {
				locale: "es-ES",
				forms: { one: "Mostrar {count} respuesta más", other: "Mostrar {count} respuestas más" },
			},
			commentOnSelection: "Comentar la selección",
			selectionTooLong: "La selección es demasiado larga para comentarla",
			selectionOneParagraph: "Selecciona texto de un solo párrafo para comentarlo",
			selectionUnsupported: "Este texto no admite comentarios. Comenta el campo entero.",
			selectionUnkeyed:
				"Este bloque aún no admite comentarios. Guarda la entrada y vuelve a intentarlo.",
		});
	});

	it("keeps the file name placeholder where the translation puts it", () => {
		const labels = translateVisualEditingToolbarLabels({
			"visualEditing.uploadingFile": [["filename"], " wird hochgeladen…"],
		});

		expect(labels.uploadingFile).toBe("{filename} wird hochgeladen…");
	});

	it("keeps every plural form of a translated count label, exact counts included", () => {
		const labels = translateVisualEditingToolbarLabels(
			{
				"visualEditing.showMoreReplies": [
					[
						"count",
						"plural",
						{
							offset: undefined,
							2: ["Pokaż jeszcze dwie odpowiedzi"],
							few: ["Pokaż ", "#", " kolejne odpowiedzi"],
							many: ["Pokaż ", ["count"], " kolejnych odpowiedzi"],
							other: ["Pokaż ", "#", " kolejnej odpowiedzi"],
						},
					],
				],
			},
			"pl",
		);

		expect(labels.showMoreReplies).toEqual({
			locale: "pl",
			forms: {
				"=2": "Pokaż jeszcze dwie odpowiedzi",
				few: "Pokaż {count} kolejne odpowiedzi",
				many: "Pokaż {count} kolejnych odpowiedzi",
				other: "Pokaż {count} kolejnej odpowiedzi",
			},
		});
	});

	it("counts in English until the catalog has the count label", () => {
		expect(translateVisualEditingToolbarLabels({}, "pl").showMoreReplies).toEqual({
			locale: "en",
			forms: { one: "Show {count} more reply", other: "Show {count} more replies" },
		});
	});

	it("counts in English while the catalog holds the untranslated English source", () => {
		const english = [
			[
				"count",
				"plural",
				{
					offset: undefined,
					one: ["Show ", "#", " more reply"],
					other: ["Show ", "#", " more replies"],
				},
			],
		];
		expect(
			translateVisualEditingToolbarLabels({ "visualEditing.showMoreReplies": english }, "ru")
				.showMoreReplies,
		).toEqual({
			locale: "en",
			forms: { one: "Show {count} more reply", other: "Show {count} more replies" },
		});
	});

	it("keeps the text a translation puts around its plural", () => {
		const around = [
			"Mostrar ",
			[
				"count",
				"plural",
				{ offset: undefined, one: ["#", " respuesta"], other: ["#", " respuestas"] },
			],
			" más",
		];
		expect(
			translateVisualEditingToolbarLabels({ "visualEditing.showMoreReplies": around }, "es")
				.showMoreReplies,
		).toEqual({
			locale: "es",
			forms: { one: "Mostrar {count} respuesta más", other: "Mostrar {count} respuestas más" },
		});
	});

	it("reads a count label kept as ICU text, and counts in English when it holds more than text", () => {
		const text = "{count, plural, =0 {Nada} one {Ver # respuesta} other {Ver # respuestas}}";
		expect(
			translateVisualEditingToolbarLabels({ "visualEditing.showMoreReplies": text }, "es")
				.showMoreReplies,
		).toEqual({
			locale: "es",
			forms: { "=0": "Nada", one: "Ver {count} respuesta", other: "Ver {count} respuestas" },
		});
		const nested = "{count, plural, one {{who} #} other {# {who}}}";
		expect(
			translateVisualEditingToolbarLabels({ "visualEditing.showMoreReplies": nested }, "es")
				.showMoreReplies.locale,
		).toBe("en");
	});
});
